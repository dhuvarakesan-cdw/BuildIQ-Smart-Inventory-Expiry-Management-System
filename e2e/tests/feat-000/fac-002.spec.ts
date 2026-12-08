import { expect, test, type APIResponse } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { apiURL, monitorTokenPath, record } from '../../support/foundation';

const criterion = 'FAC-002';
const liveness = record(criterion, 'httpExchanges', 'https-liveness');
const freshness = record(criterion, 'httpExchanges', 'no-freshness-history');

test('No completed evaluations or deliveries are reported as unknown', {
  tag: ['@FEAT-000', `@${criterion}`],
}, async ({ request }) => {
  let response: APIResponse;
  await test.step('Given the API is live but no alert evaluation or backup delivery has succeeded yet', async () => {
    const health = await request.fetch(new URL(liveness.path, apiURL).href, { method: liveness.method });
    expect(health.status()).toBe(liveness.status);
    expect(await health.json()).toEqual(liveness.body);
  });
  await test.step('When the dedicated monitor requests GET /api/v1/ops/freshness', async () => {
    response = await request.fetch(new URL(freshness.path, apiURL).href, {
      method: freshness.method,
      headers: { Authorization: `Bearer ${readFileSync(monitorTokenPath, 'ascii').trim()}` },
    });
  });
  await test.step('Then the request succeeds and the evaluation, delivery and snapshot timestamps are all unknown', async () => {
    expect(response.status()).toBe(freshness.status);
    expect(await response.json()).toEqual(freshness.body);
  });
});
