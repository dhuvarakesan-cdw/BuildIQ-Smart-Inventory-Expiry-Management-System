import { expect } from '@playwright/test';
import { api, catalogRow, database, openAs, prepare, productFields, recordsFor, responseBody, test } from '../../support/catalog';

const record = recordsFor('FAC-001');
const tag = ['@FEAT-001', '@FAC-001'];
const morgan = record('loginInputs', 'morgan-login');
const earlGrey = record('products', 'earl-grey-product');

test('Maintain and find catalog entries', { tag }, async ({ page }) => {
  const pantry = record('categories', 'pantry-category');
  const crackers = record('products', 'oat-crackers-product');
  const newProduct = record('productInputs', 'new-breakfast-tea');
  const looseTea = record('categoryInputs', newProduct.category as 'new-loose-tea-category');
  const blends = record('categoryInputs', 'renamed-tea-category');
  const morningTea = record('productInputs', 'renamed-breakfast-tea');
  const search = page.getByRole('searchbox', { name: 'Search by name or SKU' });
  const table = page.getByRole('table', { name: 'Product catalog' });
  const matchingRow = catalogRow(page, morningTea.name);

  await test.step('Given Morgan is signed in as the owner and the Pantry category already contains Oat Crackers', async () => {
    prepare('FAC-001');
    await openAs(page, morgan, '/catalog', 'Catalog');
    await page.getByRole('button', { name: `View product ${crackers.name}`, exact: true }).click();
    const details = page.getByRole('region', { name: crackers.name, exact: true });
    await expect(details.getByText(pantry.name, { exact: true })).toBeVisible();
    await details.getByRole('button', { name: 'Back to list' }).click();
  });
  await test.step('When Morgan adds the Loose Tea category and creates Breakfast Tea in it with SKU TEA-102', async () => {
    await page.getByRole('button', { name: 'Manage categories' }).click();
    await page.getByRole('button', { name: 'Add category' }).click();
    const category = page.getByRole('dialog', { name: 'Add category' });
    await category.getByLabel('Category name').fill(looseTea.name);
    await category.getByRole('button', { name: 'Save category' }).click();
    await page.getByRole('button', { name: `Rename ${looseTea.name}` }).waitFor();
    await page.getByRole('button', { name: 'Add product' }).click();
    const product = page.getByRole('dialog', { name: 'Add product' });
    await productFields(product, newProduct.input, looseTea.name);
    await product.getByRole('button', { name: 'Save product' }).click();
    await expect(catalogRow(page, newProduct.input.name).getByText(newProduct.input.sku, { exact: true })).toBeVisible();
  });
  await test.step('And Morgan renames Loose Tea to Tea Blends and changes the product name to Morning Tea', async () => {
    await page.getByRole('button', { name: `Rename ${looseTea.name}` }).click();
    const category = page.getByRole('dialog', { name: 'Rename category' });
    await category.getByLabel('Category name').fill(blends.name);
    await category.getByRole('button', { name: 'Save category' }).click();
    await page.getByRole('button', { name: `Rename ${blends.name}` }).waitFor();
    await page.getByRole('button', { name: 'Back to list' }).click();
    await page.getByRole('button', { name: `Edit product ${newProduct.input.name}` }).click();
    const product = page.getByRole('dialog', { name: 'Edit product' });
    await product.getByLabel('Product name').fill(morningTea.name);
    await product.getByRole('button', { name: 'Save product' }).click();
    await expect(product).toBeHidden();
  });
  await test.step('Then searching by name for "Morning Tea" finds the edited product', async () => {
    await search.fill(morningTea.name);
    await expect(matchingRow.getByText(newProduct.input.sku, { exact: true })).toBeVisible();
    await expect(table.getByRole('row')).toHaveCount(2);
  });
  await test.step('And searching separately by SKU for "TEA-102" finds the same product', async () => {
    await search.clear();
    await expect(catalogRow(page, crackers.name)).toBeVisible();
    await search.fill(newProduct.input.sku);
    await expect(matchingRow.getByText(newProduct.input.sku, { exact: true })).toBeVisible();
    await expect(table.getByRole('row')).toHaveCount(2);
  });
  await test.step('When Morgan clears the search and filters by Tea Blends and Active', async () => {
    await search.clear();
    await page.getByLabel('Category', { exact: true }).selectOption({ label: blends.name });
    await page.getByLabel('Status', { exact: true }).selectOption({ label: 'Active' });
  });
  await test.step('Then Morning Tea appears and Oat Crackers does not', async () => {
    await expect(matchingRow).toBeVisible();
    await expect(catalogRow(page, crackers.name)).toHaveCount(0);
    await expect(table.getByRole('row')).toHaveCount(2);
  });
  await test.step('When Morgan switches the status filter to Inactive', async () => {
    await page.getByLabel('Status', { exact: true }).selectOption({ label: 'Inactive' });
  });
  await test.step('Then Morning Tea no longer appears', async () => {
    await expect(page.getByText('No products match these filters.')).toBeVisible();
    await expect(matchingRow).toHaveCount(0);
  });
});

test('Deactivate a product without losing its history', { tag }, async ({ page }) => {
  const receipt = record('receipts', 'north-market-tea-receipt');
  const movement = record('movements', 'north-market-receipt-movement');

  await test.step('Given Morgan is signed in as the owner and Earl Grey Tea has a posted receipt and stock movement', async () => {
    prepare('FAC-001', { historyLock: true });
    await openAs(page, morgan, '/catalog', 'Catalog');
    expect(database('snapshot').product_history_lock).toContainEqual({ product_id: receipt.product_id });
  });
  await test.step('When Morgan confirms deactivation of Earl Grey Tea', async () => {
    await page.getByRole('button', { name: `Deactivate ${earlGrey.name}`, exact: true }).click();
    await page.getByRole('dialog', { name: `Deactivate ${earlGrey.name}?` })
      .getByRole('button', { name: 'Deactivate product' }).click();
  });
  await test.step('Then Earl Grey Tea appears as Inactive and is excluded by the Active filter', async () => {
    const status = page.getByLabel('Status', { exact: true });
    await expect(catalogRow(page, earlGrey.name).getByRole('cell', { name: 'Inactive', exact: true })).toBeVisible();
    await status.selectOption({ label: 'Active' });
    await expect(catalogRow(page, record('products', 'oat-crackers-product').name)).toBeVisible();
    await expect(catalogRow(page, earlGrey.name)).toHaveCount(0);
  });
  await test.step('And its original stock movement and North Market Supply purchase remain linked and unchanged', async () => {
    expect(database('snapshot').product_history_lock).toContainEqual({ product_id: earlGrey.id });
    const purchases = await responseBody(await page.request.get(`${api}/suppliers/${receipt.supplier_id}/purchases`), 200);
    expect.soft(purchases).toContainEqual(receipt.purchase);
    await page.getByLabel('Status', { exact: true }).selectOption({ label: 'Inactive' });
    await page.getByRole('button', { name: `View product ${earlGrey.name}` }).click();
    const history = page.getByRole('region', { name: earlGrey.name, exact: true });
    await expect(history.getByRole('row').filter({ hasText: movement.batch }), 'Original receipt movement is visible in product history')
      .toContainText(new RegExp(`${movement.quantity}.*${receipt.purchase.reference}|${receipt.purchase.reference}.*${movement.quantity}`));
  });
});

test('Reject a duplicate SKU on the product form', { tag }, async ({ page }) => {
  const duplicate = record('productInputs', 'duplicate-earl-grey-sku');
  const dialog = page.getByRole('dialog', { name: 'Add product' });
  let before: unknown;

  await test.step('Given Morgan is signed in as the owner and Earl Grey Tea already uses SKU TEA-101', async () => {
    prepare('FAC-001');
    await openAs(page, morgan, '/catalog', 'Catalog');
    await expect(catalogRow(page, earlGrey.name).getByText(earlGrey.sku, { exact: true })).toBeVisible();
    before = database('snapshot').product;
  });
  await test.step('When Morgan tries to add Breakfast Tea using SKU TEA-101', async () => {
    await page.getByRole('button', { name: 'Add product' }).click();
    await productFields(dialog, duplicate, record('categories', 'tea-category').name);
    await dialog.getByRole('button', { name: 'Save product' }).click();
  });
  await test.step('Then the SKU field explains that the SKU already exists', async () => {
    const sku = dialog.getByLabel('SKU', { exact: true });
    await expect(sku).toHaveAttribute('aria-invalid', 'true');
    await expect(sku).toHaveAccessibleDescription(/SKU already exists/i);
  });
  await test.step('And the original product is unchanged and no second product is saved', async () => {
    expect(database('snapshot').product).toEqual(before);
  });
});
