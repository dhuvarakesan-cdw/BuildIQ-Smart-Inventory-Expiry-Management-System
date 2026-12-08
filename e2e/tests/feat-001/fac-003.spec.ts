import { expect, type APIResponse, type Response } from '@playwright/test';
import { accessCookie, api, csrf, database, login, namedRow, openAs, prepare, recordsFor,
  responseBody, setServerTime, test } from '../../support/catalog';

const record = recordsFor('FAC-003');
const tag = ['@FEAT-001', '@FAC-003'];
const north = record('suppliers', 'north-market-supplier');
const tea = record('categories', 'tea-category');
const crackers = record('products', 'oat-crackers-product');
const casey = record('loginInputs', 'casey-login');
const riley = record('loginInputs', 'riley-login');
const morgan = record('loginInputs', 'morgan-login');

const requesters = [
  { requester: 'signed out', status: '401 Unauthorized', denial: 'anonymous-management-denial', credentials: null },
  { requester: 'Casey, signed in as inventory staff', status: '403 Forbidden', denial: 'staff-management-denial', credentials: casey },
  { requester: 'Riley, signed in as the backup approver', status: '403 Forbidden', denial: 'backup-management-denial', credentials: riley },
] as const;

for (const example of requesters) {
  test.describe(example.requester, () => {
    test('Direct requests cannot bypass management restrictions', { tag }, async ({ request }) => {
      const denial = record('expectedDenials', example.denial);
      let headers: Record<string, string> = {};
      let before: unknown;
      const replies: APIResponse[] = [];

      await test.step('Given the catalog, supplier receipts and user accounts exist', async () => {
        prepare('FAC-003', { backup: true, historyLock: true });
        before = database('snapshot');
      });
      await test.step(`And the requester is ${example.requester}`, async () => {
        if (example.credentials) {
          const session = await login(request, example.credentials);
          expect(session.user.role).toBe('staff');
          expect(session.capabilities).toEqual(example.credentials === riley ? ['approve_counts'] : []);
          headers = csrf(session);
        } else {
          expect((await request.storageState()).cookies).toEqual([]);
        }
      });
      await test.step('When the requester directly asks the API to list users, suppliers and North Market Supply purchases', async () => {
        for (const path of ['/users', '/suppliers', `/suppliers/${north.id}/purchases`]) {
          replies.push(await request.get(`${api}${path}`));
        }
      });
      await test.step('And the requester directly tries to create a product, rename a category, edit a supplier and change the backup designation', async () => {
        replies.push(await request.post(`${api}/products`, { headers, data: record('productInputs', 'unprivileged-product-create') }));
        replies.push(await request.patch(`${api}/categories/${tea.id}`, { headers, data: record('categoryInputs', 'renamed-tea-category') }));
        replies.push(await request.patch(`${api}/suppliers/${north.id}`, { headers, data: record('supplierInputs', 'north-market-updated-details') }));
        replies.push(await request.put(`${api}/users/backup`, { headers, data: record('backupDesignations', 'casey-is-backup') }));
      });
      await test.step(`Then each request is denied with ${example.status} and no protected records are returned`, async () => {
        const error = denial.status === 401
          ? { code: 'unauthenticated', message: 'Sign-in is required.' }
          : { code: 'unauthorized', message: 'You do not have permission for this action.' };
        for (const reply of replies) {
          expect.soft(reply.status(), reply.url()).toBe(denial.status);
          const { request_id: requestId, ...body } = await reply.json();
          expect.soft(body, reply.url()).toEqual(error);
          if (requestId !== undefined) expect.soft(requestId).toMatch(/^[a-f0-9]{32}$/);
        }
      });
      await test.step('And no product, category, supplier or backup designation changes', async () => {
        expect(database('snapshot')).toEqual(before);
      });
    });
  });
}

test('Inventory staff can submit a count but cannot resolve it', { tag }, async ({ page }) => {
  const input = record('countInputs', 'casey-crackers-count');
  const baseline = record('counts', 'pending-crackers-count');
  const denial = record('expectedDenials', 'staff-count-decision-denial');
  const counts = page.getByRole('table', { name: 'Inventory counts' });
  const crackerCount = namedRow(page, input.sku);
  let decision: Response;

  await test.step('Given Casey is signed in as inventory staff and Oat Crackers has no pending count', async () => {
    prepare('FAC-003');
    await openAs(page, casey, '/batches', 'Stock batches');
    await expect(counts).toBeVisible();
    await expect(crackerCount).toHaveCount(0);
  });
  await test.step('When Casey submits an observed count of 9 packs of Oat Crackers', async () => {
    await page.getByRole('button', { name: 'Submit count' }).click();
    const form = page.getByRole('dialog', { name: 'Submit count' });
    await form.getByLabel('Product').selectOption({ label: crackers.name });
    await form.getByLabel('Observed quantity').fill(input.observed_quantity);
    await form.getByRole('button', { name: 'Submit count' }).click();
  });
  await test.step('Then the count is accepted as pending', async () => {
    await expect(crackerCount.getByRole('cell', { name: /^pending$/i })).toBeVisible();
  });
  await test.step('When Casey tries to approve that count', async () => {
    [decision] = await Promise.all([
      page.waitForResponse((response) => response.url().includes(`${api}/`) && response.request().method() === 'POST'),
      crackerCount.getByRole('button', { name: 'Approve count' }).click(),
    ]);
  });
  await test.step('Then the request is forbidden and the count remains pending without a stock adjustment', async () => {
    expect(decision.status()).toBe(denial.status);
    await page.reload();
    await expect(crackerCount.getByRole('cell', { name: /^pending$/i })).toBeVisible();
    await expect(namedRow(page, crackers.name).getByRole('cell', { name: baseline.recorded_quantity, exact: true })).toBeVisible();
  });
});

test('Backup revocation takes effect before the old access token expires', { tag }, async ({ page, request }) => {
  const times = record('clocks', 'count-decision-clock');
  const initial = record('counts', 'pending-earl-grey-count');
  const remaining = record('counts', 'pending-crackers-count');
  const earlCount = namedRow(page, initial.sku);
  const crackerCount = namedRow(page, remaining.sku);
  let token: string;
  let decision: Response;

  await test.step('Given Riley signs in as the designated backup approver with pending counts for Earl Grey Tea and Oat Crackers', async () => {
    prepare('FAC-003', { backup: true });
    setServerTime(times.issued_at);
    await openAs(page, riley, '/batches', 'Stock batches');
    token = (await page.context().cookies()).find(({ name }) => name === accessCookie)?.value ?? '';
    expect(token).not.toBe('');
    await expect(earlCount.getByRole('cell', { name: /^pending$/i })).toBeVisible();
    await expect(crackerCount.getByRole('cell', { name: /^pending$/i })).toBeVisible();
  });
  await test.step('When Riley approves the Earl Grey Tea count', async () => {
    setServerTime(times.first_decision_at);
    await earlCount.getByRole('button', { name: 'Approve count' }).click();
  });
  await test.step('Then that count is resolved', async () => {
    await expect(earlCount.getByRole('cell', { name: /^(resolved|approved)$/i })).toBeVisible();
  });
  await test.step('When Morgan revokes Riley\'s backup designation', async () => {
    setServerTime(times.revoked_at);
    const owner = await login(request, morgan);
    const revoke = record('backupDesignations', 'no-backup-designated');
    expect(await responseBody(await request.put(`${api}/users/backup`, { headers: csrf(owner), data: revoke }), 200)).toEqual(revoke);
  });
  await test.step('And Riley tries to approve the Oat Crackers count with the same still-unexpired access token', async () => {
    setServerTime(times.second_decision_at);
    expect((await page.request.get(`${api}/auth/session`)).status()).toBe(200);
    [decision] = await Promise.all([
      page.waitForResponse((response) => response.url().includes(`${api}/`) && response.request().method() === 'POST'),
      crackerCount.getByRole('button', { name: 'Approve count' }).click(),
    ]);
    expect(await decision.request().headerValue('cookie')).toContain(`${accessCookie}=${token}`);
  });
  await test.step('Then the request is forbidden and the Oat Crackers count remains pending without a stock adjustment', async () => {
    expect(decision.status()).toBe(record('expectedDenials', 'revoked-backup-decision-denial').status);
    await page.reload();
    await expect(crackerCount.getByRole('cell', { name: /^pending$/i })).toBeVisible();
    await expect(namedRow(page, crackers.name).getByRole('cell', { name: remaining.recorded_quantity, exact: true })).toBeVisible();
  });
});
