import { execFileSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test as base, type APIRequestContext, type APIResponse, type Locator, type Page } from '@playwright/test';
import type approvedSeed from '../fixtures/feat-001-catalog_suppliers_and_access.seed.json';
import { focusByTab } from './foundation';

export const catalogURL = 'https://127.0.0.1:4174';
export const catalogApiURL = 'http://127.0.0.1:8001';
export const api = '/api/v1';
export const accessCookie = '__Host-inventory_access';
export const renewalCookie = '__Host-inventory_renewal';

const seed: typeof approvedSeed = JSON.parse(readFileSync(
  resolve(__dirname, '../fixtures/feat-001-catalog_suppliers_and_access.seed.json'), 'utf8',
));
const clockPath = resolve(__dirname, '../.tmp/catalog/clock.json');
type Criterion = keyof typeof seed.scenarios;
type Group = Exclude<keyof typeof seed, 'scenarios'>;
type Credentials = { username: string; password: string };
type Session = { csrf_token: string; user: { username: string; role: string }; capabilities: string[] };

export function recordsFor(criterion: Criterion) {
  return <Section extends Group, Key extends keyof typeof seed[Section] & string>(section: Section, key: Key) => {
    if (!seed.scenarios[criterion].includes(key)) throw new Error(`${criterion} does not reference ${section}/${key}`);
    return seed[section][key];
  };
}

function selected<Section extends Group>(criterion: Criterion, section: Section): Array<typeof seed[Section][keyof typeof seed[Section]]> {
  const record = recordsFor(criterion);
  return (Object.keys(seed[section]) as Array<keyof typeof seed[Section] & string>)
    .filter((key) => seed.scenarios[criterion].includes(key))
    .map((key) => record(section, key));
}

export function database(operation: 'reset' | 'transfer' | 'snapshot', payload: unknown = null) {
  const backend = resolve(__dirname, '../../backend');
  const output = execFileSync(resolve(__dirname, '../.tmp/foundation-venv/bin/python'), [
    resolve(__dirname, 'catalog-db.py'), operation,
  ], {
    input: JSON.stringify(payload), encoding: 'utf8', cwd: backend,
    env: { ...process.env, PYTHONPATH: backend, PYTHONDONTWRITEBYTECODE: '1' },
  });
  return output.trim() ? JSON.parse(output) : undefined;
}

function clock(): { epoch: number; rate: number } {
  return JSON.parse(readFileSync(clockPath, 'utf8'));
}

function updateClock(state: ReturnType<typeof clock>) {
  writeFileSync(`${clockPath}.next`, JSON.stringify(state));
  renameSync(`${clockPath}.next`, clockPath);
}

export function setServerTime(date: string) {
  updateClock({ ...clock(), epoch: Date.parse(date) / 1_000 });
}

export function rateTimer() {
  const start = clock().rate;
  return (seconds: number) => updateClock({ ...clock(), rate: start + seconds });
}

export function prepare(criterion: Criterion, options: { backup?: boolean; enableDana?: boolean; historyLock?: boolean } = {}) {
  const record = recordsFor(criterion);
  const settings = recordsFor('FAC-004')('authSettings', 'controlled-session-settings');
  updateClock({ epoch: Math.floor(Date.now() / 1_000), rate: clock().rate + settings.login_window_seconds + 1 });
  database('reset', {
    users: selected(criterion, 'users').map((user) => {
      const key = `${user.username}-login` as keyof typeof seed.loginInputs;
      const credentials = seed.scenarios[criterion].includes(key) ? record('loginInputs', key) : seed.loginInputs[key];
      if (!credentials) throw new Error(`No fixture credentials for ${user.username}`);
      const enable = options.enableDana && user.id === record('accountUpdates', 'enable-dana-before-sign-in').user_id;
      return { ...user, active: enable ? true : user.active, password: credentials.password };
    }),
    categories: selected(criterion, 'categories'), suppliers: selected(criterion, 'suppliers'),
    products: selected(criterion, 'products'),
    backup: options.backup ? record('backupDesignations', 'riley-is-backup').user_id : null,
    historyLocks: options.historyLock ? [record('receipts', 'north-market-tea-receipt').product_id] : [],
  });
}

export const test = base.extend({ baseURL: catalogURL, ignoreHTTPSErrors: true, locale: 'en-US', timezoneId: 'UTC' });

export async function responseBody(response: APIResponse, status: number) {
  expect(response.status(), `${response.url()} ${await response.text()}`).toBe(status);
  return response.json();
}

export async function login(request: APIRequestContext, credentials: Credentials): Promise<Session> {
  return responseBody(await request.post(`${api}/auth/login`, {
    headers: { Origin: catalogURL }, data: credentials,
  }), 200);
}

export function csrf(session: Session) {
  return { Origin: catalogURL, 'X-CSRF-Token': session.csrf_token };
}

export async function openAs(page: Page, credentials: Credentials, path: string, heading: string) {
  await login(page.request, credentials);
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
}

export function namedRow(page: Page, name: string) {
  return page.getByRole('row').filter({ has: page.getByRole('cell', { name, exact: true }) });
}

export function catalogRow(page: Page, name: string) {
  return page.getByRole('row').filter({ has: page.getByRole('button', { name: `View product ${name}`, exact: true }) });
}

export async function keyActivate(page: Page, target: Locator) {
  await focusByTab(page, target);
  await page.keyboard.press('Enter');
}

export async function productFields(dialog: Locator, product: {
  name: string; sku: string; unit: string; min_stock: string; purchase_price: string;
  selling_price: string; expiry_tracked: boolean;
}, category: string) {
  await dialog.getByLabel('Product name', { exact: true }).fill(product.name);
  await dialog.getByLabel('SKU', { exact: true }).fill(product.sku);
  await dialog.getByLabel('Category', { exact: true }).selectOption({ label: category });
  await dialog.getByLabel('Unit', { exact: true }).fill(product.unit);
  await dialog.getByLabel('Minimum stock', { exact: true }).fill(product.min_stock);
  await dialog.getByLabel('Purchase price', { exact: true }).fill(product.purchase_price);
  await dialog.getByLabel('Selling price', { exact: true }).fill(product.selling_price);
  await dialog.getByLabel('Expiry tracking', { exact: true }).selectOption(String(product.expiry_tracked));
}
