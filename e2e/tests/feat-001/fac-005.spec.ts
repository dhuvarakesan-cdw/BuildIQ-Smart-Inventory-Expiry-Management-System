import { expect, type Locator } from '@playwright/test';
import { api, catalogRow, keyActivate, login, namedRow, openAs, prepare, recordsFor, test } from '../../support/catalog';
import { expectVisibleFocus, focusByTab } from '../../support/foundation';

const record = recordsFor('FAC-005');
const tag = ['@FEAT-001', '@FAC-005'];
const earlGrey = record('products', 'earl-grey-product');
const north = record('suppliers', 'north-market-supplier');
const casey = record('users', 'staff-casey');
const riley = record('users', 'staff-riley');

test('Owner operates management screens with a keyboard', { tag }, async ({ page }) => {
  const workspace = page.getByRole('navigation', { name: 'Workspace', exact: true });
  const add = page.getByRole('button', { name: 'Add product', exact: true });
  const deactivate = page.getByRole('button', { name: `Deactivate ${earlGrey.name}`, exact: true });
  const product = page.getByRole('dialog', { name: 'Add product' });
  const sku = product.getByLabel('SKU', { exact: true });
  const supplier = page.getByRole('dialog', { name: 'Edit supplier' });
  const account = page.getByRole('dialog', { name: 'Edit user' });
  const confirmation = page.getByRole('dialog', { name: `Designate ${casey.display_name} as backup?`, exact: true });

  async function enter(field: Locator, value: string) {
    await focusByTab(page, field);
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText(value);
  }

  await test.step('Given Morgan is signed in as the owner', async () => {
    prepare('FAC-005', { backup: true });
    await openAs(page, record('loginInputs', 'morgan-login'), '/', 'Smart Inventory');
  });
  await test.step('When Morgan uses only the keyboard to open Catalog and choose Add product', async () => {
    await keyActivate(page, workspace.getByRole('link', { name: 'Catalog', exact: true }));
    await expect(page.getByRole('heading', { name: 'Catalog', level: 1 })).toBeVisible();
    await expect(add).toBeEnabled();
    await keyActivate(page, add);
  });
  await test.step('Then focus is visible on Product name and the form fields have accessible labels including SKU and Category', async () => {
    await expectVisibleFocus(product.getByRole('textbox', { name: 'Product name', exact: true }));
    await expect(sku).toHaveAccessibleName('SKU');
    await expect(product.getByRole('combobox', { name: 'Category', exact: true })).toHaveAccessibleName('Category');
  });
  await test.step('When Morgan submits otherwise valid product details with the existing Earl Grey Tea SKU', async () => {
    const duplicate = record('productInputs', 'duplicate-earl-grey-sku');
    await enter(product.getByLabel('Product name'), duplicate.name);
    await enter(sku, duplicate.sku);
    const category = product.getByLabel('Category', { exact: true });
    await focusByTab(page, category);
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await expect(category).toHaveValue(String(duplicate.category_id));
    await enter(product.getByLabel('Unit', { exact: true }), duplicate.unit);
    const tracking = product.getByLabel('Expiry tracking');
    await focusByTab(page, tracking);
    await page.keyboard.press('End');
    await expect(tracking).toHaveValue(String(duplicate.expiry_tracked));
    await enter(product.getByLabel('Minimum stock'), duplicate.min_stock);
    await enter(product.getByLabel('Purchase price'), duplicate.purchase_price);
    await enter(product.getByLabel('Selling price'), duplicate.selling_price);
    await keyActivate(page, product.getByRole('button', { name: 'Save product' }));
  });
  await test.step('Then the error is associated with SKU and focus moves to that field', async () => {
    await expect(sku).toHaveAccessibleDescription(/SKU already exists/i);
    await expect(sku).toHaveAttribute('aria-invalid', 'true');
    await expect(sku).toBeFocused();
  });
  await test.step('When Morgan closes the form with Escape', async () => {
    await page.keyboard.press('Escape');
  });
  await test.step('Then focus returns to Add product', async () => {
    await expect(product).toBeHidden();
    await expect(add).toBeFocused();
  });
  await test.step('When Morgan opens the deactivation confirmation for Earl Grey Tea and cancels by keyboard', async () => {
    await keyActivate(page, deactivate);
    const dialog = page.getByRole('dialog', { name: `Deactivate ${earlGrey.name}?` });
    await keyActivate(page, dialog.getByRole('button', { name: 'Cancel', exact: true }));
    await expect(dialog).toBeHidden();
  });
  await test.step('Then focus returns to the deactivation control and Earl Grey Tea remains active', async () => {
    await expect(deactivate).toBeFocused();
    await expect(catalogRow(page, earlGrey.name).getByRole('cell', { name: 'Active', exact: true })).toBeVisible();
  });
  await test.step('When Morgan navigates by keyboard to Suppliers and opens the editor for North Market Supply', async () => {
    await keyActivate(page, workspace.getByRole('link', { name: 'Suppliers', exact: true }));
    await keyActivate(page, page.getByRole('button', { name: `Edit supplier ${north.name}` }));
  });
  await test.step('Then Supplier name, Contact and Address have accessible labels and the editor receives focus', async () => {
    await expect(supplier.getByRole('textbox', { name: 'Supplier name', exact: true })).toBeFocused();
    for (const name of ['Contact', 'Address']) {
      await expect(supplier.getByRole('textbox', { name, exact: true })).toBeVisible();
    }
  });
  await test.step('When Morgan closes the editor and navigates by keyboard to Users & permissions', async () => {
    await page.keyboard.press('Escape');
    await keyActivate(page, workspace.getByRole('link', { name: /^Users(?: & permissions)?$/i }));
    await expect(page.getByRole('region', { name: 'User management', exact: true })).toBeVisible();
  });
  await test.step('And Morgan opens the account editor for Casey', async () => {
    await keyActivate(page, page.getByRole('button', { name: `Edit ${casey.display_name}`, exact: true }));
  });
  await test.step('Then Display name, Username, New password and Account status have accessible labels and the editor receives focus', async () => {
    await expect(account.getByRole('textbox', { name: 'Display name', exact: true })).toBeFocused();
    await expect(account.getByRole('textbox', { name: 'Username', exact: true })).toBeVisible();
    await expect(account.getByLabel(/^New password(?: \(optional\))?$/i)).toHaveAccessibleName(/^New password/i);
    await expect(account.getByRole('combobox', { name: 'Account status', exact: true })).toBeVisible();
  });
  await test.step('When Morgan closes the account editor and chooses to designate Casey as backup', async () => {
    await page.keyboard.press('Escape');
    await keyActivate(page, page.getByRole('button', { name: `Designate ${casey.display_name}`, exact: true }));
  });
  await test.step('Then a focused confirmation dialog explains the change before it is saved', async () => {
    await expect(confirmation).toHaveAccessibleDescription(new RegExp(`${casey.display_name}.*${riley.display_name}.*backup`, 'i'));
    await expect.poll(() => confirmation.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
    const accounts = await page.request.get(`${api}/users`);
    expect(accounts.status()).toBe(200);
    expect((await accounts.json()).backup_user_id).toBe(riley.id);
  });
  await test.step('When Morgan confirms the change by keyboard', async () => {
    await keyActivate(page, confirmation.getByRole('button', { name: 'Designate backup', exact: true }));
  });
  await test.step('Then Casey is shown as the backup approver and Riley is no longer designated', async () => {
    const userRow = (displayName: string) => page.getByRole('row').filter({
      has: page.getByRole('button', { name: `Edit ${displayName}`, exact: true }),
    });
    await expect(userRow(casey.display_name).getByRole('cell', { name: 'Backup approver', exact: true })).toBeVisible();
    await expect(userRow(riley.display_name).getByRole('cell', { name: 'No approval', exact: true })).toBeVisible();
  });
});

const employees = [
  { employee: casey.display_name, role: 'inventory staff', credentials: record('loginInputs', 'casey-login'), capabilities: [] },
  { employee: riley.display_name, role: 'the backup approver', credentials: record('loginInputs', 'riley-login'), capabilities: ['approve_counts'] },
];

for (const example of employees) {
  test.describe(example.employee, () => {
    test('Staff and backup see only permitted navigation and product fields', { tag }, async ({ page }) => {
      const picker = page.getByRole('table', { name: 'Active products' });
      const privateFields = /purchase price|selling price|preferred supplier|supplier details/i;
      const management = [
        { path: '/catalog', heading: 'Catalog', section: 'Catalog controls' },
        { path: '/suppliers', heading: 'Suppliers', section: 'Supplier directory' },
        { path: '/users', heading: 'Users & permissions', section: 'User management' },
      ];
      const blocked = new Map<string, { heading: boolean; section: boolean; fields: number; records: number }>();

      await test.step(`Given ${example.employee} is signed in as ${example.role}`, async () => {
        prepare('FAC-005', { backup: true });
        const session = await login(page.request, example.credentials);
        expect(session.user.role).toBe('staff');
        expect(session.capabilities).toEqual(example.capabilities);
        await page.goto('/');
        await expect(page.getByRole('heading', { name: 'Smart Inventory', level: 1 })).toBeVisible();
      });
      await test.step('When the employee explores the workspace and searches for Earl Grey Tea in the product picker', async () => {
        await page.getByRole('link', { name: 'Product picker', exact: true }).click();
        await page.getByRole('searchbox', { name: 'Search by name or SKU' }).fill(earlGrey.name);
      });
      await test.step('Then the picker shows the product name, SKU and unit without purchase price, selling price or supplier details', async () => {
        const row = namedRow(page, earlGrey.name);
        for (const value of [earlGrey.name, earlGrey.sku, earlGrey.unit]) {
          await expect(row.getByRole('cell', { name: value, exact: true })).toBeVisible();
        }
        await expect(picker.getByRole('columnheader', { name: privateFields })).toHaveCount(0);
        for (const value of [earlGrey.purchase_price, earlGrey.selling_price, north.name]) {
          await expect(row.getByText(value, { exact: true })).toHaveCount(0);
        }
      });
      await test.step('And Catalog, Suppliers and Users & permissions management links are absent', async () => {
        const workspace = page.getByRole('navigation', { name: 'Workspace', exact: true });
        await expect(workspace.getByRole('link', { name: /^(Catalog|Suppliers|Users(?: & permissions)?)$/i })).toHaveCount(0);
      });
      await test.step('When the employee tries to open any of those management pages directly', async () => {
        for (const route of management) {
          await page.goto(route.path);
          await expect(page.getByRole('heading', { level: 1, name: /^(Access unavailable|Catalog|Suppliers|Users(?: & permissions)?)$/i })).toBeVisible();
          const main = page.getByRole('main');
          blocked.set(route.path, {
            heading: await main.getByRole('heading', { level: 1, name: 'Access unavailable', exact: true }).isVisible(),
            section: await main.getByRole('region', { name: route.section, exact: true }).isVisible(),
            fields: await main.getByLabel(/purchase price|selling price|preferred supplier|supplier name|contact|address|username|account status/i).count(),
            records: await main.getByText(/North Market Supply|Sam at dispatch|12 Market Lane/i).count(),
          });
        }
      });
      await test.step('Then the management page and its private fields are not displayed', async () => {
        for (const route of management) {
          expect.soft(blocked.get(route.path), route.path).toEqual({ heading: true, section: false, fields: 0, records: 0 });
        }
      });
    });
  });
}
