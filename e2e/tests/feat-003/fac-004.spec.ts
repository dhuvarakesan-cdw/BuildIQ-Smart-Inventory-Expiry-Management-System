import type { APIResponse } from '@playwright/test';
import { batchName, body, conflict, expect, snapshot, stockScenarios, test } from '../../support/stock';

const scenario = stockScenarios('FAC-004', (title, details, run) => test(title, details, run));

scenario('Approve a nonzero count exactly once', (stock, { reviewer }) => {
  const backup = reviewer.startsWith('Riley');
  const key = backup ? 'backup-approve-short' : 'owner-approve-short';
  let pending;
  let decision: APIResponse;
  let duplicate: APIResponse;
  let adjustmentId: string;
  return [
    async () => {
      await stock.prepare();
      if (backup) await body(await stock.backup('riley-is-backup'), 200);
      pending = await stock.pending();
      await conflict(await stock.movement('sell-early-milk'), 'COUNT_LOCKED');
    },
    async () => { decision = await stock.decision(key, pending.id); },
    async () => { duplicate = await stock.decision(`${key}-again`, pending.id); },
    async () => {
      const fixture = stock.record('decisionInputs', key);
      const decidedAt = stock.record('clocks', fixture.clock).now;
      const result = await body(decision, 200);
      expect(result).toMatchObject({ id: pending.id, status: 'approved', decided_by: fixture.actor_id, decided_at: decidedAt });
      expect(result.movement_id).toEqual(expect.any(String));
      adjustmentId = result.movement_id;
      expect(await stock.historyCount(pending.id)).toMatchObject({
        status: 'approved', decided_by: fixture.actor_id, decided_by_name: backup ? 'Riley' : 'Morgan',
        decided_at: decidedAt, movement_id: adjustmentId,
      });
      await stock.open('/counts');
      await expect(stock.countRow().getByRole('cell', { name: backup ? 'Riley' : 'Morgan', exact: true })).toBeVisible();
      await expect(stock.countRow().getByRole('cell', { name: /12\/8\/2026, 12:15:00 PM/ })).toBeVisible();
    },
    async () => {
      await conflict(duplicate, 'COUNT_RESOLVED');
      const adjustments = (await stock.get('/movements')).filter(({ type }) => type === 'count_variance');
      expect(adjustments).toMatchObject([
        { id: adjustmentId, count_id: pending.id, quantity_delta: '-2', batch_code: expect.stringMatching(batchName('MILK-EARLY')) },
      ]);
      await stock.balance('MILK-EARLY', 3);
    },
    async () => {
      await stock.balance('MILK-EARLY', 3, false);
      const retried = await body(await stock.movement('sell-early-milk'), 201);
      expect(retried).toMatchObject({
        balance: '1', movement: { batch_code: expect.stringMatching(batchName('MILK-EARLY')), type: 'sale', quantity_delta: '-2' },
      });
    },
  ];
});

scenario('Approve a count with no variance without creating a movement', (stock) => {
  let pending;
  let before;
  let response: APIResponse;
  return [
    async () => {
      await stock.prepare();
      pending = await stock.pending('pending-matching-count');
      before = snapshot().stock_movement;
    },
    async () => { response = await stock.decision('owner-approve-matching', pending.id); },
    async () => {
      const decidedAt = stock.record('clocks', 'decision-time').now;
      expect(await body(response, 200)).toMatchObject({ status: 'approved', decided_at: decidedAt });
      expect(await stock.historyCount(pending.id)).toMatchObject({ status: 'approved', decided_by_name: 'Morgan', decided_at: decidedAt });
      await stock.balance('MILK-EARLY', 5, false);
    },
    async () => {
      expect(await stock.historyCount(pending.id)).toMatchObject({ movement_id: null });
      expect(snapshot().stock_movement).toEqual(before);
      await stock.balance('MILK-EARLY', 5);
    },
  ];
});

scenario('Reject a count and release its lock without adjusting stock', (stock) => {
  let pending;
  let before;
  let response: APIResponse;
  return [
    async () => {
      await stock.prepare();
      await body(await stock.backup('riley-is-backup'), 200);
      pending = await stock.pending();
      before = snapshot().stock_movement;
    },
    async () => { response = await stock.decision('backup-reject-short', pending.id); },
    async () => {
      const decidedAt = stock.record('clocks', 'decision-time').now;
      expect(await body(response, 200)).toMatchObject({ status: 'rejected' });
      expect(await stock.historyCount(pending.id)).toMatchObject({ status: 'rejected', decided_by_name: 'Riley', decided_at: decidedAt });
      await stock.open('/counts');
      await expect(stock.countRow().getByRole('cell', { name: 'Rejected', exact: true })).toBeVisible();
      await expect(stock.countRow().getByRole('cell', { name: 'Riley', exact: true })).toBeVisible();
      await expect(stock.countRow().getByRole('cell', { name: /12\/8\/2026, 12:15:00 PM/ })).toBeVisible();
    },
    async () => {
      await stock.balance('MILK-EARLY', 5, false);
      expect(await stock.historyCount(pending.id)).toMatchObject({ movement_id: null });
      expect(snapshot().stock_movement).toEqual(before);
    },
  ];
});

scenario('Direct count decision requests require current authority', (stock, { actor }) => {
  const revoked = actor.startsWith('Riley');
  let pending;
  let before;
  let response: APIResponse;
  return [
    async () => {
      await stock.prepare();
      pending = await stock.pending();
      if (revoked) {
        await body(await stock.backup('riley-is-backup'), 200);
        expect((await stock.actor('riley')).session.capabilities).toContain('approve_counts');
        await body(await stock.backup('backup-revoked'), 200);
      } else {
        expect((await stock.actor('casey')).session.capabilities).not.toContain('approve_counts');
      }
      before = snapshot();
    },
    async () => { response = await stock.decision(revoked ? 'revoked-backup-approve-short' : 'staff-approve-short', pending.id); },
    async () => { expect(await body(response, 403)).toMatchObject({ code: 'unauthorized' }); },
    async () => {
      expect(await stock.historyCount(pending.id)).toMatchObject({ status: 'pending', movement_id: null });
      await stock.balance('MILK-EARLY', 5, true);
      expect(snapshot()).toEqual(before);
    },
  ];
});
