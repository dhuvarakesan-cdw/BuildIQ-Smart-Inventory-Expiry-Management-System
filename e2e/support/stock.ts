import { test as base, expect } from '@playwright/test';
import type { APIRequest, APIRequestContext, APIResponse, Locator, Page, Response } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export { expect };
export const stockURL = 'https://127.0.0.1:4175';
const api = '/api/v1';
const basename = 'feat-003-stock_ledger_and_reconciliation';
const runtime = resolve(__dirname, '../.tmp/stock');
const seed = JSON.parse(readFileSync(resolve(__dirname, `../fixtures/${basename}.seed.json`), 'utf8'));
const feature = readFileSync(resolve(__dirname, `../features/${basename}.feature`), 'utf8');
const raceMarker = resolve(runtime, 'writer-ready');

type Examples = Record<string, string>;
type Scenario = { title: string; tags: string[]; steps: string[]; examples: Examples[] };
const scenarios: Scenario[] = [];
let current: Scenario | undefined;
let tags: string[] = [];
let columns: string[] = [];
for (const source of feature.split(/\r?\n/)) {
  const line = source.trim();
  if (line.startsWith('@')) {
    tags = line.split(/\s+/);
  } else if (/^Scenario(?: Outline)?: /.test(line)) {
    current = { title: line.replace(/^Scenario(?: Outline)?: /, ''), tags, steps: [], examples: [] };
    scenarios.push(current);
    tags = [];
  } else if (current && /^(Given|When|Then|And|But) /.test(line)) {
    current.steps.push(line);
  } else if (line.startsWith('Examples:')) {
    columns = [];
  } else if (current && line.startsWith('|')) {
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (columns.length === 0) columns = cells;
    else current.examples.push(Object.fromEntries(columns.map((column, index) => [column, cells[index]])));
  }
}

export type Criterion = 'FAC-001' | 'FAC-002' | 'FAC-003' | 'FAC-004' | 'FAC-005';
type Role = 'casey' | 'morgan' | 'riley';
type Session = { csrf_token: string; capabilities: string[]; user: { id: number } };
type Actor = { request: APIRequestContext; session: Session };
type Step = () => Promise<unknown> | unknown;
type Register = (title: string, details: { tag: string[] }, run: (fixtures: { page: Page; playwright: { request: APIRequest } }) => Promise<void>) => void;
export const test = base.extend({ baseURL: stockURL, ignoreHTTPSErrors: true, locale: 'en-US', timezoneId: 'UTC' });

export function stockScenarios(fac: Criterion, register: Register) {
  return (title: string, build: (stock: Stock, values: Examples) => Step[]) => {
    const scenario = scenarios.find((entry) => entry.title === title && entry.tags.includes(`@${fac}`));
    if (!scenario) throw new Error(`No approved scenario: ${fac} ${title}`);
    for (const values of scenario.examples.length ? scenario.examples : [{}]) {
      const registerCase = () => register(title, { tag: scenario.tags }, async ({ page, playwright }) => {
        const stock = new Stock(fac, page, playwright.request);
        const steps = build(stock, values);
        expect(steps).toHaveLength(scenario.steps.length);
        try {
          for (const [index, text] of scenario.steps.entries()) {
            await test.step(text.replace(/<([^>]+)>/g, (_, key) => values[key]), steps[index]);
          }
        } finally {
          await stock.dispose();
        }
      });
      if (scenario.examples.length) test.describe(Object.values(values).join(' | '), registerCase);
      else registerCase();
    }
  };
}

export async function body(response: APIResponse | Response, status: number) {
  expect(response.status(), `${response.url()} ${await response.text()}`).toBe(status);
  return response.json();
}

export async function conflict(response: APIResponse, code: string) {
  expect(await body(response, 409)).toMatchObject({ code });
}

export function database(operation: string, payload: unknown = null) {
  const backend = resolve(__dirname, '../../backend');
  const output = execFileSync(resolve(__dirname, '../.tmp/foundation-venv/bin/python'), [resolve(__dirname, 'stock-db.py'), operation], {
    cwd: backend, input: JSON.stringify(payload), encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: backend, PYTHONDONTWRITEBYTECODE: '1' },
  });
  return output ? JSON.parse(output) : undefined;
}

export const snapshot = () => database('snapshot');

export function batchName(batch: string) {
  return new RegExp(`^${batch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
}

export class Stock {
  private actors = new Map<Role, Actor>();
  private contexts: APIRequestContext[] = [];

  constructor(private fac: Criterion, readonly page: Page, private requests: APIRequest) {}

  record(group: string, key: string) {
    if (!seed.scenarios[this.fac].includes(key) || !Object.hasOwn(seed[group], key)) {
      throw new Error(`Missing ${this.fac} seed record: ${group}.${key}`);
    }
    return seed[group][key];
  }

  selected(group: string) {
    return Object.keys(seed[group]).filter((key) => seed.scenarios[this.fac].includes(key))
      .map((key) => this.record(group, key));
  }

  async prepare(policy?: string) {
    const windowPath = resolve(runtime, 'login-window');
    const previous = existsSync(windowPath) ? Number(readFileSync(windowPath, 'utf8')) : 0;
    writeFileSync(windowPath, String(previous + 1));
    database('reset', {
      users: this.selected('users').map((user) => ({
        ...user,
        password: this.selected('loginInputs').find(({ username }) => username === user.username)?.password
          ?? 'not-used-in-this-criterion',
      })),
      categories: this.selected('categories'), suppliers: this.selected('suppliers'), products: this.selected('products'),
    });
    const baseline = this.record('inventorySetups', 'baseline-inventory');
    this.policy(policy ?? baseline.default_policy);
    for (const name of baseline.receipts_in_posting_order) {
      const receipt = this.record('movementInputs', name);
      this.clock(receipt.clock);
      const posted = await body(await this.movement(name), 201);
      if (receipt.input.batch_code) {
        expect(posted.movement.batch_id).toBe(baseline.batch_ids[receipt.input.batch_code]);
      }
    }
    this.clock(baseline.default_clock);
  }

  clock(key: string): string {
    const { now } = this.record('clocks', key);
    writeFileSync(resolve(runtime, 'stock-clock'), now);
    return now;
  }

  policy(key: string) {
    database('policy', { ...this.record('storePolicies', key), owner_id: this.record('users', 'owner-morgan').id });
  }

  async actor(role: Role): Promise<Actor> {
    const signedIn = this.actors.get(role);
    if (signedIn) return signedIn;
    const request = await this.requests.newContext({ baseURL: stockURL, ignoreHTTPSErrors: true });
    this.contexts.push(request);
    const session: Session = await body(await request.post(`${api}/auth/login`, {
      headers: { Origin: stockURL }, data: this.record('loginInputs', `${role}-login`),
    }), 200);
    const actor = { request, session };
    this.actors.set(role, actor);
    return actor;
  }

  async dispose() {
    await Promise.all(this.contexts.map((request) => request.dispose()));
  }

  async write(role: Role, path: string, data: unknown, race?: string, method = 'POST') {
    const { request, session } = await this.actor(role);
    return request.fetch(`${api}${path}`, {
      method, data, headers: {
        Origin: stockURL, 'X-CSRF-Token': session.csrf_token, ...(race ? { 'X-E2E-Race': race } : {}),
      },
    });
  }

  async get(path: string, role: Role = 'casey') {
    return body(await (await this.actor(role)).request.get(`${api}${path}`), 200);
  }

  movement(key: string, race?: string) {
    return this.write('casey', '/movements', this.record('movementInputs', key).input, race);
  }

  count(key: string, race?: string) {
    return this.write('casey', '/counts', this.record('countInputs', key).input, race);
  }

  async pending(key = 'pending-short-count') {
    const fixture = this.record('countStates', key);
    const count = await body(await this.count(fixture.submission), 201);
    expect(count).toMatchObject(fixture.resource);
    return count;
  }

  backup(key: string) {
    return this.write('morgan', '/users/backup', this.record('backupDesignations', key), undefined, 'PUT');
  }

  decision(key: string, id: number) {
    const fixture = this.record('decisionInputs', key);
    if (fixture.clock) this.clock(fixture.clock);
    const actor = this.selected('users').find((user) => user.id === fixture.actor_id);
    return this.write(actor.username, `/counts/${id}/decision`, fixture.input);
  }

  async overlap(key: string) {
    const { first_writer, competing_writer } = this.record('concurrentCommands', key);
    const command = (name: string, participant: string) => seed.countInputs[name]
      ? this.count(name, participant) : this.movement(name, participant);
    rmSync(raceMarker, { force: true });
    const first = command(first_writer, 'first');
    await expect.poll(() => existsSync(raceMarker), { intervals: [25, 50, 100] }).toBe(true);
    return Promise.all([first, command(competing_writer, 'second')]);
  }

  async scope(batch: string | null) {
    const { scopes } = await this.get('/stock-availability');
    const scope = scopes.find(({ batch_code }) => batch === null ? batch_code === null : batchName(batch).test(batch_code ?? ''));
    expect(scope, `availability for ${batch ?? 'undated rice'}`).toBeDefined();
    return scope;
  }

  async balance(batch: string | null, quantity: string | number, locked?: boolean) {
    const scope = await this.scope(batch);
    expect(scope.on_hand).toBe(String(quantity));
    if (locked !== undefined) expect(scope.count_locked).toBe(locked);
  }

  async historyCount(id: number) {
    const counts = await this.get('/counts');
    const count = counts.find((row) => row.id === id);
    expect(count).toBeDefined();
    return count;
  }

  async open(path: '/movements' | '/counts' | '/suppliers', role: Role = 'casey') {
    const { request } = await this.actor(role);
    await this.page.context().addCookies((await request.storageState()).cookies);
    await this.page.goto(`${stockURL}${path}`);
    const headings = { '/movements': 'Movement history', '/counts': 'Count history', '/suppliers': 'Supplier directory' };
    await expect(this.page.getByRole('heading', { name: headings[path], exact: true })).toBeVisible();
  }

  label(name: string) {
    return this.page.getByRole('dialog').getByLabel(name, { exact: true });
  }

  button(name: string) {
    return this.page.getByRole('button', { name, exact: true });
  }

  async form(type: string, product = 'whole-milk') {
    await this.label('Movement type').selectOption(type);
    await this.label('SKU').selectOption(String(this.record('products', product).id));
  }

  async selectBatch(batch: string) {
    const id = this.record('inventorySetups', 'baseline-inventory').batch_ids[batch];
    await this.label('Batch').selectOption(String(id));
  }

  async prepareReceipt(key: string) {
    const { input } = this.record('movementInputs', key);
    await this.form('receipt');
    await this.label('Batch code').fill(input.batch_code);
    await this.label('Printed expiry (YYYY-MM-DD)').fill(input.expiry_date);
    await this.label('Supplier').selectOption(String(input.supplier_id));
    await this.label('Unit cost').fill(input.unit_cost);
    await this.label('Quantity').fill(input.quantity);
    await expect(this.button('Revalidate stock')).toBeEnabled();
  }

  async capturePost(path: string, action: () => Promise<unknown>) {
    const [response] = await Promise.all([
      this.page.waitForResponse((candidate) => new URL(candidate.url()).pathname === `${api}${path}`
        && candidate.request().method() === 'POST'), action(),
    ]);
    return response;
  }

  movementRow(batch: string, type: string) {
    const table = this.page.getByRole('table', { name: 'Movement history' });
    return table.getByRole('row').filter({ has: this.page.getByRole('cell', { name: batchName(batch) }) })
      .filter({ has: this.page.getByRole('cell', { name: type, exact: true }) });
  }

  countRow() {
    return this.page.getByRole('table', { name: 'Count history' }).getByRole('row').filter({ hasText: /MILK-EARLY/i });
  }
}

export async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let index = 0; index < 50; index += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      await expect(target).toBeFocused();
      return;
    }
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

export async function keyActivate(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  await tabTo(page, target);
  await page.keyboard.press('Enter');
}
