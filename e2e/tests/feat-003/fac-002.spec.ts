import { expect, keyActivate, snapshot, stockScenarios, test } from '../../support/stock';

const scenario = stockScenarios('FAC-002', (title, details, run) => test(title, details, run));
const suggestion = /Suggested batch: MILK-EARLY · Expires 2026-12-10 · 5 cartons? available/i;

scenario('Accept the earliest eligible batch with the keyboard', (stock) => {
  return [
    async () => {
      await stock.prepare();
      expect(await stock.scope('MILK-EARLY')).toMatchObject({ sale_eligible: true });
      expect(await stock.scope('MILK-LATE')).toMatchObject({ sale_eligible: true });
      await stock.open('/movements');
    },
    () => keyActivate(stock.page, stock.button('Record movement')),
    () => expect(stock.label('Movement type')).toBeFocused(),
    () => stock.form('sale'),
    () => expect(stock.page.getByText(suggestion)).toBeVisible(),
    () => expect(stock.label('Batch')).toHaveValue(''),
    async () => {
      await keyActivate(stock.page, stock.button('Use batch'));
      await expect(stock.label('Batch')).toHaveValue(String(stock.record('movementInputs', 'sell-early-milk').input.batch_id));
      await stock.label('Quantity').fill(stock.record('movementInputs', 'sell-early-milk').input.quantity);
      await stock.button('Post movement').click();
    },
    async () => {
      await expect(stock.movementRow('MILK-EARLY', 'Sale').getByRole('cell', { name: '-2', exact: true })).toBeVisible();
      await stock.balance('MILK-EARLY', 3);
      await stock.balance('MILK-LATE', 8);
      await expect(stock.movementRow('MILK-LATE', 'Sale')).toHaveCount(0);
    },
  ];
});

scenario('Override a suggested batch', (stock) => {
  return [
    async () => {
      await stock.prepare();
      await stock.open('/movements');
      await stock.button('Record movement').click();
      await stock.form('sale');
      await expect(stock.page.getByText(suggestion)).toBeVisible();
      await stock.label('Quantity').fill(stock.record('movementInputs', 'sell-late-milk').input.quantity);
    },
    async () => {
      await stock.button('Use batch').click();
      await expect(stock.label('Batch')).toHaveValue(String(stock.record('movementInputs', 'sell-early-milk').input.batch_id));
      await stock.selectBatch('MILK-LATE');
      await stock.button('Post movement').click();
    },
    async () => {
      await expect(stock.movementRow('MILK-LATE', 'Sale').getByRole('cell', { name: '-2', exact: true })).toBeVisible();
      await stock.balance('MILK-LATE', 6);
      await stock.balance('MILK-EARLY', 5);
      await expect(stock.movementRow('MILK-EARLY', 'Sale')).toHaveCount(0);
    },
  ];
});

scenario('Never substitute a different batch for a blocked choice', (stock, { batch, reason, quantity }) => {
  const locked = reason === 'A pending count locks stock';
  const short = reason === 'Insufficient stock';
  const key = locked ? 'sell-early-milk' : short ? 'sell-short-milk' : 'sell-expired-milk';
  let before;
  return [
    async () => {
      await stock.prepare();
      if (locked) await stock.pending();
      expect(Number((await stock.scope('MILK-LATE')).available)).toBeGreaterThanOrEqual(Number(quantity));
      before = snapshot();
      await stock.open('/movements');
      await stock.button('Record movement').click();
      await stock.form('sale');
    },
    async () => {
      const { input } = stock.record('movementInputs', key);
      await stock.selectBatch(batch);
      await expect(stock.label('Batch')).toHaveValue(String(input.batch_id));
      await stock.label('Quantity').fill(input.quantity);
      await stock.button('Post movement').click();
    },
    async () => {
      const dialog = stock.page.getByRole('dialog');
      const message = locked ? /Stock is locked by.*count #/ : short
        ? /quantity no greater than the stock on hand|not enough stock|insufficient stock/i : /Expired stock cannot be sold/;
      await expect(dialog.getByText(message).first()).toBeVisible();
      await expect(stock.button('Post movement')).toBeEnabled();
      await expect(dialog).toBeVisible();
    },
    () => { expect(snapshot()).toEqual(before); },
  ];
});

scenario('Store policy verification gates even undated sales', (stock) => {
  let before;
  return [
    async () => {
      await stock.prepare('unverified-end-policy');
      await stock.balance(null, 10);
      before = snapshot();
      await stock.open('/movements');
      await stock.button('Record movement').click();
      await stock.form('sale', 'long-grain-rice');
    },
    async () => {
      await stock.label('Quantity').fill(stock.record('movementInputs', 'sell-undated-rice').input.quantity);
      await expect(stock.button('Revalidate stock')).toBeEnabled();
      await stock.button('Post movement').click();
    },
    async () => {
      await expect(stock.page.getByRole('dialog').getByText(/Sales are blocked until the owner verifies/).first()).toBeVisible();
      await stock.balance(null, 10);
      expect(snapshot()).toEqual(before);
    },
    async () => {
      stock.clock('follow-up-time');
      stock.policy('end-policy-verified-after-block');
      await stock.button('Revalidate stock').click();
      await expect(stock.button('Revalidate stock')).toBeEnabled();
      await stock.button('Post movement').click();
    },
    async () => {
      await expect(stock.movementRow('Undated', 'Sale').getByRole('cell', { name: /Long Grain Rice/ })).toBeVisible();
      const sales = (await stock.get('/movements')).filter(({ type }) => type === 'sale');
      expect(sales).toMatchObject([{ batch_id: null, batch_code: null, quantity_delta: '-5' }]);
      await stock.balance(null, 5);
    },
  ];
});

scenario('Evaluate eligibility on the printed date using the store cutoff', (stock, { cutoff, batch }) => {
  return [
    async () => {
      await stock.prepare();
      stock.policy(cutoff === 'start' ? 'verified-start-policy' : 'verified-end-policy');
      stock.clock('new-york-printed-date-start');
    },
    async () => {
      await stock.open('/movements');
      await stock.button('Record movement').click();
      await stock.form('sale');
    },
    () => expect(stock.page.getByText(new RegExp(`^Suggested batch: ${batch} ·`, 'i'))).toBeVisible(),
  ];
});
