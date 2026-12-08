import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import type foundationSeed from '../fixtures/feat-000-foundation.seed.json';

export const apiURL = 'http://127.0.0.1:8000';
export const previewURL = 'http://127.0.0.1:4173';
export const monitorTokenPath = resolve(__dirname, '../.tmp/foundation-monitor-token');

const seed: typeof foundationSeed = JSON.parse(readFileSync(
  resolve(__dirname, '../fixtures/feat-000-foundation.seed.json'), 'utf8',
));

type SeedGroup = Exclude<keyof typeof seed, 'scenarios'>;

export function record<Group extends SeedGroup, Key extends keyof typeof seed[Group] & string>(
  criterion: keyof typeof seed.scenarios, group: Group, key: Key,
): typeof seed[Group][Key] {
  if (!seed.scenarios[criterion].includes(key)) {
    throw new Error(`The seed does not link ${group}/${key} to ${criterion}.`);
  }
  return seed[group][key];
}

export async function focusByTab(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let tabs = 0; tabs < 24; tabs += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

export async function expectVisibleFocus(target: Locator) {
  await expect(target).toBeFocused();
  await expect.poll(() => target.evaluate((element) => {
    const { outlineStyle, outlineWidth, outlineColor } = getComputedStyle(element);
    return element.matches(':focus-visible') &&
      !['none', 'hidden'].includes(outlineStyle) && Number.parseFloat(outlineWidth) > 0 &&
      !['transparent', 'rgba(0, 0, 0, 0)'].includes(outlineColor);
  })).toBe(true);
}
