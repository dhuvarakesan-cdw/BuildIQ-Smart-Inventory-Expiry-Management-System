import type { APIResponse, Response } from '@playwright/test';
import { batchName, body, conflict, database, expect, snapshot, stockScenarios, test } from '../../support/stock';

const scenario = stockScenarios('FAC-005', (title, details, run) => test(title, details, run));

scenario('Replay a committed receipt but reject a changed payload using the same key', (stock) => {
  let original;
  let retry: APIResponse;
  let conflicting: APIResponse;
  let committed;
  const replay = stock.record('replays', 'milk-receipt-replay');
  return [
    async () => {
      await stock.prepare();
      original = await body(await stock.movement(replay.command), 201);
      expect(original).toMatchObject({
        balance: '6', movement: { batch_code: expect.stringMatching(batchName('MILK-NEW')), quantity_delta: '6' },
      });
      const receipt = (await stock.get('/movements', 'morgan')).find(({ id }) => id === original.movement.id);
      expect(Number(receipt.unit_cost)).toBe(2.4);
      committed = snapshot();
    },
    async () => { stock.clock(replay.retry_clock); retry = await stock.movement(replay.command); },
    async () => {
      expect(original.movement.posted_at).toBe(stock.record('clocks', 'posting-time').now);
      expect(await body(retry, 201)).toEqual(original);
    },
    async () => { conflicting = await stock.movement(replay.conflicting_command); },
    () => conflict(conflicting, 'REQUEST_CONFLICT'),
    async () => {
      await stock.balance('MILK-NEW', 6);
      const after = snapshot();
      expect(after).toEqual(committed);
      const scope = after.stock_scope.find(({ normalized_batch_code }) => batchName('MILK-NEW').test(normalized_batch_code ?? ''));
      expect(after.stock_movement.filter(({ scope_id }) => scope_id === scope.id)).toMatchObject([
        { id: original.movement.id, type: 'receipt', unit_cost: 2400, quantity_delta: 6000 },
      ]);
      expect(after.stock_layer.filter(({ scope_id }) => scope_id === scope.id)).toEqual([
        { scope_id: scope.id, source_sequence: original.movement.sequence, remaining_quantity: 6000 },
      ]);
    },
  ];
});

scenario('Roll back an outgoing movement partway through cost allocation', (stock) => {
  const fault = stock.record('faults', 'rice-second-layer-failure');
  const { input } = stock.record('movementInputs', fault.command);
  let before;
  let older;
  let newer;
  let failure: Response;
  let retry: Response;
  return [
    async () => {
      await stock.prepare();
      await stock.balance(null, 10);
      before = snapshot();
      const scope = before.stock_scope.find(({ product_id }) => product_id === input.product_id);
      [older, newer] = before.stock_movement.filter(({ scope_id }) => scope_id === scope.id);
      expect([older, newer]).toMatchObject([
        { quantity_delta: 4000, unit_cost: 1100 }, { quantity_delta: 6000, unit_cost: 1400 },
      ]);
      expect(before.stock_layer.filter(({ scope_id }) => scope_id === scope.id).map(({ remaining_quantity }) => remaining_quantity))
        .toEqual([4000, 6000]);
      await stock.open('/movements');
      await stock.button('Record movement').click();
      await stock.form(input.type, 'long-grain-rice');
      await stock.label('Quantity').fill(input.quantity);
      await expect(stock.button('Revalidate stock')).toBeEnabled();
    },
    async () => {
      database('fault', { stage: fault.stage, source_sequence: newer.sequence });
      failure = await stock.capturePost('/movements', () => stock.button('Post movement').click());
    },
    async () => {
      expect(await body(failure, 500)).toMatchObject({ code: 'request_failed' });
      await expect(stock.page.getByRole('dialog').getByText('The request could not be completed.')).toBeVisible();
      await stock.balance(null, 10);
      const after = snapshot();
      for (const table of ['stock_movement', 'stock_scope', 'stock_layer']) expect(after[table]).toEqual(before[table]);
    },
    async () => {
      await stock.balance(null, 10, false);
      expect(snapshot()).toEqual(before);
    },
    async () => {
      database('clear-fault');
      retry = await stock.capturePost('/movements', () => stock.button('Post movement').click());
    },
    async () => {
      const rejectedInput = failure.request().postDataJSON();
      expect(rejectedInput).toMatchObject({ product_id: input.product_id, quantity: input.quantity, batch_id: null, type: input.type });
      expect(rejectedInput.request_id).toEqual(expect.any(String));
      expect(retry.request().postDataJSON()).toEqual(rejectedInput);
      const { movement } = await body(retry, 201);
      const after = snapshot();
      expect(after.stock_movement.slice(before.stock_movement.length)).toMatchObject([
        { id: movement.id, type: 'sale', scope_id: older.scope_id, quantity_delta: -5000 },
      ]);
      expect(after.stock_allocation).toEqual([...before.stock_allocation,
        { outgoing_sequence: movement.sequence, source_sequence: older.sequence, quantity: 4000 },
        { outgoing_sequence: movement.sequence, source_sequence: newer.sequence, quantity: 1000 },
      ]);
      expect(after.stock_layer.filter(({ scope_id }) => scope_id === older.scope_id).map(({ remaining_quantity }) => remaining_quantity))
        .toEqual([0, 5000]);
      await stock.balance(null, 5);
    },
  ];
});

scenario('Roll back a count decision before its changes can commit', (stock) => {
  const fault = stock.record('faults', 'count-decision-write-failure');
  const fixture = stock.record('decisionInputs', fault.command);
  let pending;
  let before;
  let failure: Response;
  let retry: Response;
  const decisionPath = () => `/counts/${pending.id}/decision`;
  const submit = () => stock.button('Confirm decision').click();
  return [
    async () => {
      await stock.prepare();
      pending = await stock.pending(fixture.count);
      await stock.balance('MILK-EARLY', 5, true);
      before = snapshot();
      await stock.open('/counts', 'morgan');
      await stock.button(`Review count #${pending.id}`).click();
      await stock.label('Decision').selectOption(fixture.input.decision);
    },
    async () => {
      stock.clock(fault.clock);
      database('fault', { stage: fault.stage, count_id: pending.id });
      failure = await stock.capturePost(decisionPath(), submit);
    },
    async () => {
      expect(await body(failure, 500)).toMatchObject({ code: 'request_failed' });
      await expect(stock.page.getByRole('dialog').getByText('The request could not be completed.')).toBeVisible();
      expect(await stock.historyCount(pending.id)).toMatchObject({ movement_id: null });
      const after = snapshot();
      for (const table of ['stock_movement', 'stock_scope', 'stock_layer', 'stock_allocation']) expect(after[table]).toEqual(before[table]);
    },
    async () => {
      expect(await stock.historyCount(pending.id)).toMatchObject({ status: 'pending' });
      await stock.balance('MILK-EARLY', 5, true);
      expect(snapshot()).toEqual(before);
    },
    async () => {
      database('clear-fault');
      retry = await stock.capturePost(decisionPath(), submit);
    },
    async () => {
      expect(retry.request().postDataJSON()).toEqual(failure.request().postDataJSON());
      const result = await body(retry, 200);
      expect(result).toMatchObject({ status: 'approved', id: pending.id, decided_by: fixture.actor_id });
      const after = snapshot();
      expect(after.stock_movement.slice(before.stock_movement.length)).toMatchObject([
        { id: result.movement_id, type: 'count_variance', count_id: pending.id, quantity_delta: -2000 },
      ]);
      await stock.balance('MILK-EARLY', 3, false);
    },
  ];
});
