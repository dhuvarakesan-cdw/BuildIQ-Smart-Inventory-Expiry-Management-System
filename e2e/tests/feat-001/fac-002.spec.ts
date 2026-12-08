import { expect } from '@playwright/test';
import { api, namedRow, openAs, prepare, recordsFor, responseBody, test } from '../../support/catalog';

const record = recordsFor('FAC-002');

test('Edit a supplier without changing products or posted receipts', { tag: ['@FEAT-001', '@FAC-002'] }, async ({ page }) => {
  const north = record('suppliers', 'north-market-supplier');
  const riverside = record('suppliers', 'riverside-supplier');
  const tea = record('products', 'earl-grey-product');
  const crackers = record('products', 'oat-crackers-product');
  const teaReceipt = record('receipts', 'north-market-tea-receipt');
  const crackerReceipt = record('receipts', 'riverside-crackers-receipt');
  const updated = record('supplierInputs', 'north-market-updated-details');
  const purchases = page.getByRole('table', { name: 'Posted receipts' });
  const openPurchases = () => page.getByRole('button', { name: `View purchases for ${north.name}` }).click();

  async function expectOriginalReceipt() {
    await expect.configure({ soft: true }).poll(async () => {
      const cells = await namedRow(page, teaReceipt.purchase.reference).getByRole('cell').allTextContents();
      const [sku, batch, quantity, unitCost, postedAt, reference] = cells;
      return cells.length ? { sku, batch, quantity, unit_cost: unitCost, posted_at: postedAt, reference } : null;
    }, { message: 'North Market shows the original posted receipt row' }).toEqual({
      ...teaReceipt.purchase,
      posted_at: new Date(teaReceipt.purchase.posted_at).toLocaleString('en-US', { timeZone: 'UTC' }),
    });
  }

  await test.step('Given Morgan is signed in as the owner', async () => {
    prepare('FAC-002', { historyLock: true });
    await openAs(page, record('loginInputs', 'morgan-login'), '/suppliers', 'Suppliers');
  });
  await test.step('And North Market Supply posted a receipt for Earl Grey Tea on November 2, 2026 at 09:00 UTC', async () => {
    const rows = await responseBody(await page.request.get(`${api}/suppliers/${teaReceipt.supplier_id}/purchases`), 200);
    expect.soft(rows).toContainEqual(teaReceipt.purchase);
    expect(teaReceipt.product_id).toBe(tea.id);
  });
  await test.step('And Riverside Wholesale posted a receipt for Oat Crackers on November 2, 2026 at 10:00 UTC', async () => {
    const rows = await responseBody(await page.request.get(`${api}/suppliers/${riverside.id}/purchases`), 200);
    expect.soft(rows).toContainEqual(crackerReceipt.purchase);
    expect(crackerReceipt.product_id).toBe(crackers.id);
  });
  await test.step('When Morgan opens the purchases for North Market Supply', async () => {
    await openPurchases();
    await expect(page.getByRole('heading', { name: `Purchases for ${north.name}` })).toBeVisible();
  });
  await test.step('Then the Earl Grey Tea receipt appears with its original reference, quantity, unit cost and posting time', async () => {
    await expectOriginalReceipt();
  });
  await test.step('And the Riverside Wholesale receipt does not appear', async () => {
    await expect(purchases.getByRole('cell', { name: crackerReceipt.purchase.reference, exact: true })).toHaveCount(0);
    await expect(purchases.getByRole('cell', { name: crackerReceipt.purchase.sku, exact: true })).toHaveCount(0);
  });
  await test.step('When Morgan edits North Market Supply\'s contact to "Taylor at dispatch" and address to "40 Market Lane"', async () => {
    await page.getByRole('button', { name: `Edit supplier ${north.name}` }).click();
    const editor = page.getByRole('dialog', { name: 'Edit supplier' });
    await editor.getByLabel('Contact', { exact: true }).fill(updated.contact);
    await editor.getByLabel('Address', { exact: true }).fill(updated.address);
    await editor.getByRole('button', { name: 'Save supplier' }).click();
    await expect(editor).toBeHidden();
  });
  await test.step('Then the supplier shows the updated contact and address', async () => {
    const supplier = namedRow(page, north.name);
    await expect(supplier.getByRole('cell', { name: updated.contact, exact: true })).toBeVisible();
    await expect(supplier.getByRole('cell', { name: updated.address, exact: true })).toBeVisible();
  });
  await test.step('And Earl Grey Tea still lists North Market Supply as its preferred supplier', async () => {
    await page.getByRole('link', { name: 'Catalog', exact: true }).click();
    await page.getByRole('button', { name: `View product ${tea.name}` }).click();
    const details = page.getByRole('region', { name: tea.name, exact: true });
    await expect(details.getByText('Preferred supplier', { exact: true })).toBeVisible();
    await expect(details.getByText(north.name, { exact: true })).toBeVisible();
  });
  await test.step('And North Market Supply\'s purchase history still shows only the same unaltered receipt', async () => {
    await page.getByRole('link', { name: 'Suppliers', exact: true }).click();
    await openPurchases();
    await expectOriginalReceipt();
    await expect(purchases.getByRole('row')).toHaveCount(2);
  });
});
