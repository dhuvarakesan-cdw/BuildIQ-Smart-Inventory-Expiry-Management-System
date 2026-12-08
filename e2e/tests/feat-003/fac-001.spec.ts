import type { APIResponse } from '@playwright/test';
import { batchName, body, conflict, expect, snapshot, stockScenarios, test } from '../../support/stock';

const scenario = stockScenarios('FAC-001', (title, details, run) => test(title, details, run));

scenario('Receive dated milk from a supplier', (stock) => {
  let posted;
  return [
    async () => {
      await stock.prepare();
      await stock.open('/movements');
      await stock.button('Record movement').click();
    },
    async () => {
      await stock.prepareReceipt('receive-new-milk');
      posted = await stock.capturePost('/movements', () => stock.button('Post movement').click());
    },
    async () => {
      expect(await body(posted, 201)).toMatchObject({
        movement: { batch_code: expect.stringMatching(batchName('MILK-NEW')), expiry_date: '2026-12-20', supplier_name: 'North Market Supply' },
      });
      const row = stock.movementRow('MILK-NEW', 'Receipt');
      await expect(row.getByRole('cell', { name: /Whole Milk/ })).toBeVisible();
      await expect(row.getByRole('cell', { name: '+6', exact: true })).toBeVisible();
    },
    async () => {
      await stock.balance('MILK-NEW', 6);
      await stock.open('/suppliers', 'morgan');
      await stock.button('View purchases for North Market Supply').click();
      const row = stock.page.getByRole('table', { name: 'Posted receipts' }).getByRole('row')
        .filter({ has: stock.page.getByRole('cell', { name: batchName('MILK-NEW') }) });
      await expect(row.getByRole('cell', { name: /^2\.40?$/ })).toBeVisible();
    },
  ];
});

scenario('Reject a tracked receipt with no printed expiry', (stock) => {
  let before;
  let response: APIResponse;
  return [
    async () => { await stock.prepare(); before = snapshot(); },
    async () => { response = await stock.movement('receive-milk-without-expiry'); },
    async () => { expect(await body(response, 422)).toMatchObject({ code: 'invalid_input' }); },
    () => { expect(snapshot()).toEqual(before); },
  ];
});

scenario('Record the exact batch removed from stock', (stock, { batch, reason, starting, quantity, remaining }) => {
  const key = reason === 'Waste' ? 'waste-expired-milk' : 'damage-early-milk';
  let posted;
  let now: string;
  return [
    async () => { await stock.prepare(); now = stock.clock('posting-time'); },
    async () => { await stock.balance(batch, starting); await stock.open('/movements'); },
    async () => {
      const { input } = stock.record('movementInputs', key);
      await stock.button('Record movement').click();
      await stock.form(input.type);
      await stock.selectBatch(batch);
      await stock.label('Quantity').fill(input.quantity);
      posted = await stock.capturePost('/movements', () => stock.button('Post movement').click());
    },
    async () => {
      expect((await body(posted, 201)).movement.posted_at).toBe(now);
      const row = stock.movementRow(batch, reason);
      await expect(row.getByRole('cell', { name: 'Casey', exact: true })).toBeVisible();
      await expect(row.getByRole('cell', { name: `-${quantity}`, exact: true })).toBeVisible();
      await expect(row.getByRole('cell', { name: /12\/8\/2026, 12:00:00 PM/ })).toBeVisible();
    },
    () => stock.balance(batch, remaining),
  ];
});

scenario('Reject a removal larger than the selected batch', (stock) => {
  let before;
  let response: APIResponse;
  return [
    async () => { await stock.prepare(); await stock.balance('MILK-EARLY', 5); before = snapshot(); },
    async () => { response = await stock.movement('oversized-damage'); },
    () => conflict(response, 'INSUFFICIENT_STOCK'),
    async () => { await stock.balance('MILK-EARLY', 5); expect(snapshot()).toEqual(before); },
  ];
});

scenario('Competing removals cannot overspend a batch', (stock) => {
  let before;
  let results: APIResponse[];
  let committed;
  return [
    async () => { await stock.prepare(); await stock.balance('MILK-EARLY', 5); before = snapshot(); },
    async () => { results = await stock.overlap('overlapping-removals'); },
    async () => {
      expect(results.map((response) => response.status()).sort()).toEqual([201, 409]);
      committed = (await body(results.find((response) => response.status() === 201)!, 201)).movement;
      await conflict(results.find((response) => response.status() === 409)!, 'INSUFFICIENT_STOCK');
    },
    async () => {
      await stock.balance('MILK-EARLY', 1);
      const after = snapshot();
      expect(after.stock_movement.slice(before.stock_movement.length)).toMatchObject([
        { id: committed.id, scope_id: 1, quantity_delta: -4000 },
      ]);
      expect(after.stock_allocation).toEqual([...before.stock_allocation,
        { outgoing_sequence: committed.sequence, source_sequence: before.stock_movement[0].sequence, quantity: 4000 }]);
    },
  ];
});
