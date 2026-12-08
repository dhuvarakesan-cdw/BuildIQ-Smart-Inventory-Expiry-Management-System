import type { APIResponse } from '@playwright/test';
import { batchName, body, conflict, database, expect, keyActivate, snapshot, stockScenarios, test } from '../../support/stock';

const scenario = stockScenarios('FAC-003', (title, details, run) => test(title, details, run));

scenario('Submit a count and see the stock snapshot and lock', (stock) => {
  const launcher = stock.button('Submit physical count');
  return [
    async () => { await stock.prepare(); await stock.balance('MILK-EARLY', 5); await stock.open('/counts'); },
    () => keyActivate(stock.page, launcher),
    () => expect(stock.label('SKU')).toBeFocused(),
    async () => {
      const { input } = stock.record('countInputs', 'count-early-three');
      await stock.label('SKU').selectOption(String(input.product_id));
      await stock.selectBatch('MILK-EARLY');
      await stock.label('Observed quantity').fill(input.observed_quantity);
    },
    () => keyActivate(stock.page, stock.button('Submit count')),
    async () => {
      const row = stock.countRow();
      for (const label of ['5', '3', '-2', 'Pending · Count locked']) {
        await expect(row.getByRole('cell', { name: label, exact: true })).toBeVisible();
      }
      expect(await stock.get('/counts')).toMatchObject([stock.record('countStates', 'pending-short-count').resource]);
    },
    async () => { await stock.balance('MILK-EARLY', 5, true); await expect(launcher).toBeFocused(); },
  ];
});

scenario('The pending count blocks writes only for its own batch', (stock, { movement }) => {
  const commands = {
    receipt: ['replenish-early-milk', 'replenish-late-milk', 'receipt', 10],
    sale: ['sell-early-milk', 'sell-late-milk', 'sale', 6],
    'damage removal': ['damage-early-milk', 'damage-late-milk', 'damage', 6],
    'opening entry': ['opening-early-milk', 'opening-late-milk', 'opening', 10],
  } as const;
  const [early, late, kind, remaining] = commands[movement as keyof typeof commands];
  let before;
  let afterEarly;
  let blocked;
  let posted;
  let count;
  const post = (key: string) => kind === 'opening'
    ? database('opening', stock.record('openingCommands', key)) : stock.movement(key);
  return [
    async () => {
      await stock.prepare();
      count = await stock.pending();
      await stock.balance('MILK-EARLY', 5, true);
      await stock.balance('MILK-LATE', 8, false);
      before = snapshot();
    },
    async () => {
      blocked = await post(early);
      afterEarly = snapshot();
      posted = await post(late);
    },
    async () => {
      const error = kind === 'opening' ? blocked : await body(blocked, 409);
      expect(error).toMatchObject({ code: kind === 'opening' ? 'count_locked' : 'COUNT_LOCKED', details: { count_id: count.id } });
      expect(afterEarly).toEqual(before);
      await stock.balance('MILK-EARLY', 5, true);
    },
    async () => {
      const result = kind === 'opening' ? posted : (await body(posted, 201)).movement;
      const ledger = await stock.get('/movements');
      expect(ledger.filter(({ id }) => id === result.id)).toMatchObject([
        { batch_code: expect.stringMatching(batchName('MILK-LATE')), type: kind, quantity_delta: String(remaining - 8) },
      ]);
      await stock.balance('MILK-LATE', remaining, false);
    },
  ];
});

scenario('A count snapshot and overlapping sale follow commit order', (stock, { first, recorded, variance }) => {
  const saleFirst = first === 'sale';
  let saleResponse: APIResponse;
  let countResponse: APIResponse;
  let before;
  let count;
  return [
    async () => { await stock.prepare(); await stock.balance('MILK-EARLY', 5); before = snapshot(); },
    async () => {
      const results = await stock.overlap(saleFirst ? 'sale-commits-before-count' : 'count-commits-before-sale');
      [saleResponse, countResponse] = saleFirst ? results : results.reverse();
    },
    async () => {
      count = await body(countResponse, 201);
      const expected = { recorded_quantity: recorded, observed_quantity: '2', variance, status: 'pending' };
      expect(count).toMatchObject(expected);
      expect(await stock.historyCount(count.id)).toMatchObject(expected);
    },
    async () => {
      const after = snapshot();
      if (saleFirst) {
        const { movement } = await body(saleResponse, 201);
        expect(after.stock_movement.slice(before.stock_movement.length)).toMatchObject([
          { id: movement.id, type: 'sale', quantity_delta: -2000, scope_id: 1 },
        ]);
      } else {
        await conflict(saleResponse, 'COUNT_LOCKED');
        for (const table of ['stock_movement', 'stock_scope', 'stock_layer', 'stock_allocation']) {
          expect(after[table]).toEqual(before[table]);
        }
      }
      await stock.balance('MILK-EARLY', recorded, true);
      expect((await stock.scope('MILK-EARLY')).count_id).toBe(count.id);
    },
  ];
});
