import { expect, test, type APIResponse, type Page } from '@playwright/test';
import { expectVisibleFocus, focusByTab, previewURL, record } from '../../support/foundation';

const criterion = 'FAC-001';
const tags = { tag: ['@FEAT-000', `@${criterion}`] };
const online = record(criterion, 'httpExchanges', 'preview-health');
const unavailable = record(criterion, 'httpExchanges', 'preview-api-unavailable');
const stock = record(criterion, 'previewStates', 'unconnected-stock');
const search = record(criterion, 'previewStates', 'short-search');
const viewportKeys = ['mobile-portrait', 'tablet-portrait', 'desktop'] as const;

const connection = (page: Page) => page.getByRole('region', { name: 'Connection status' });
const inventory = (page: Page) => page.getByRole('region', { name: 'Inventory at a glance' });

async function expectEmptyInventory(page: Page) {
  await expect(inventory(page).getByRole('status')).toHaveText('No inventory has been connected yet.');
  await expect(inventory(page).getByRole('table', { name: 'Inventory preview' })
    .getByRole('cell')).toHaveCount(stock.rows.length);
}

test('The running preview reaches the live API', tags, async ({ page, request }) => {
  let response: APIResponse;
  await test.step('Given the operator has started the web preview and the API', async () => {
    await expect(await request.get(previewURL)).toBeOK();
  });
  await test.step('When a client sends GET /api/health', async () => {
    response = await request.fetch(online.path, { method: online.method });
  });
  await test.step('Then the response is HTTP 200 with only a status of "ok"', async () => {
    expect(response.status()).toBe(online.status);
    expect(await response.json()).toEqual(online.body);
  });
  await test.step('When a user opens the overview in the preview', async () => {
    await page.goto('/');
  });
  await test.step('Then the connection status shows "Online"', async () => {
    await expect(connection(page).getByText('Online', { exact: true })).toBeVisible();
  });
});

for (const key of viewportKeys) {
  const { width, height } = record(criterion, 'viewports', key);
  test.describe(`${width} CSS pixels`, () => {
    test('Use the shell by keyboard in either theme', tags, async ({ page }) => {
      const themeControl = page.getByRole('button', { name: 'Dark theme', exact: true });
      const root = page.locator('html');
      const workspace = page.getByRole('navigation', { name: 'Workspace' });
      const main = page.getByRole('main');

      await test.step('Given the overview is open in light theme at a viewport width of <width> CSS pixels', async () => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: 'light' });
        await page.goto('/');
        await expect(root).toHaveCSS('color-scheme', 'light');
      });
      await test.step('When the user presses Tab and activates "Skip to content"', async () => {
        await page.keyboard.press('Tab');
        await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
        await page.keyboard.press('Enter');
      });
      await test.step('Then focus moves to the main content', async () => {
        await expect(main).toBeFocused();
      });
      await test.step('When the user navigates to "Products" using only the keyboard', async () => {
        await focusByTab(page, workspace.getByRole('link', { name: 'Products', exact: true }));
        await page.keyboard.press('Enter');
      });
      await test.step('Then the Products heading receives focus', async () => {
        await expect(main.getByRole('heading', { name: 'Products', level: 1 })).toBeFocused();
      });
      await test.step('And navigation and content fit without horizontal page scrolling', async () => {
        await expect(workspace).toBeVisible();
        await expect(main).toBeVisible();
        await expect.poll(() => page.evaluate(() =>
          document.scrollingElement!.scrollWidth - document.documentElement.clientWidth,
        )).toBeLessThanOrEqual(0);
      });
      await test.step('When the user focuses the "Dark theme" control and activates it', async () => {
        await focusByTab(page, themeControl);
        await page.keyboard.press('Space');
      });
      await test.step('Then the control has a visible focus indicator and is announced as pressed', async () => {
        await expectVisibleFocus(themeControl);
        await expect(page.getByRole('button', { name: 'Dark theme', pressed: true })).toBeFocused();
      });
      await test.step('And the shell uses dark theme', async () => {
        await expect(root).toHaveCSS('color-scheme', 'dark');
      });
      await test.step('When the user activates the same control again', async () => {
        await page.keyboard.press('Space');
      });
      await test.step('Then the shell returns to light theme and the control is announced as not pressed', async () => {
        await expect(root).toHaveCSS('color-scheme', 'light');
        await expect(page.getByRole('button', { name: 'Dark theme', pressed: false })).toBeVisible();
      });
    });

    if (key !== 'tablet-portrait') {
      test('The inventory filter announces an error and restores focus', tags, async ({ page }) => {
        const trigger = page.getByRole('button', { name: 'Filter inventory', exact: true });
        const dialog = page.getByRole('dialog', { name: 'Filter inventory', exact: true });
        const field = dialog.getByLabel('Product name or SKU', { exact: true });
        const apply = dialog.getByRole('button', { name: 'Apply filter', exact: true });
        const error = 'Enter at least two characters.';

        await test.step('Given the overview is open with no inventory at a viewport width of <width> CSS pixels', async () => {
          await page.setViewportSize({ width, height });
          await page.goto('/');
          await expectEmptyInventory(page);
        });
        await test.step('When the user opens "Filter inventory" with the keyboard', async () => {
          await focusByTab(page, trigger);
          await page.keyboard.press('Enter');
        });
        await test.step('Then the dialog is announced as "Filter inventory"', async () => {
          await expect(dialog).toBeVisible();
          await expect(dialog).toHaveAccessibleName('Filter inventory');
        });
        await test.step('And focus is on the field labeled "Product name or SKU"', async () => {
          await expect(field).toBeFocused();
        });
        await test.step('When the user enters a one-character search and activates "Apply filter" with the keyboard', async () => {
          await page.keyboard.type(search.query);
          await focusByTab(page, apply);
          await page.keyboard.press('Enter');
        });
        await test.step('Then "Enter at least two characters." is announced and associated with the search field', async () => {
          await expect(dialog.getByRole('alert').filter({ hasText: error })).toHaveText(error);
          await expect(field).toHaveAccessibleDescription(error);
        });
        await test.step('And keyboard focus remains inside the dialog while it is open', async () => {
          await expect(dialog.locator(':focus')).toBeFocused();
          await focusByTab(page, apply);
          await page.keyboard.press('Tab');
          await expect(dialog.locator(':focus')).toBeFocused();
          await page.keyboard.press('Shift+Tab');
          await expect(dialog.locator(':focus')).toBeFocused();
        });
        await test.step('When the user presses Escape', async () => {
          await page.keyboard.press('Escape');
        });
        await test.step('Then the dialog closes and visible focus returns to "Filter inventory"', async () => {
          await expect(dialog).toBeHidden();
          await expectVisibleFocus(trigger);
        });
      });
    }
  });
}

test('An empty inventory is distinct from an unavailable API', tags, async ({ page }) => {
  const healthURL = new URL(unavailable.path, previewURL).href;

  await test.step('Given no inventory is connected and the API is unavailable', async () => {
    await page.route(healthURL, (route) => route.fulfill({
      status: unavailable.status, json: unavailable.body,
    }));
  });
  await test.step('When the user opens the overview', async () => {
    await page.goto('/');
  });
  await test.step('Then the inventory preview explains that no inventory has been connected yet', async () => {
    await expectEmptyInventory(page);
  });
  await test.step('And connection status shows "Offline" and announces that the API is unavailable', async () => {
    await expect(connection(page).getByText('Offline', { exact: true })).toBeVisible();
    await expect(connection(page).getByRole('alert')).toContainText('API is unavailable.');
  });
  await test.step('When the API becomes available and the user activates "Retry" with the keyboard', async () => {
    await page.unroute(healthURL);
    await focusByTab(page, connection(page).getByRole('button', { name: 'Retry', exact: true }));
    await page.keyboard.press('Enter');
  });
  await test.step('Then connection status shows "Online" while the inventory preview remains empty', async () => {
    await expect(connection(page).getByText('Online', { exact: true })).toBeVisible();
    await expectEmptyInventory(page);
  });
});
