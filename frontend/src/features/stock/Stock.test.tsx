import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../../App';
import apiRequest from '../../api/client';
import type { ProductPickerItem, Session } from '../../api/client';
import { availabilityPath, countsPath, movementsPath, productsPath, suggestionsPath } from './api';
import type { Count, StockScope } from './api';

jest.mock('../../api/client', () => ({
  __esModule: true,
  ...jest.requireActual<typeof import('../../api/client')>('../../api/client'),
  default: jest.fn(),
}));

const request = jest.mocked(apiRequest);
const product: ProductPickerItem = {
  id: 7, sku: 'TEA', name: 'Tea', category_id: 1, unit: 'box', expiry_tracked: true, active: true,
};
const batch: StockScope = {
  product_id: product.id, sku: product.sku, product_name: product.name, batch_id: 12,
  batch_code: 'early', expiry_date: '2027-01-01', unit: 'box', on_hand: '8', available: '8',
  expired_quantity: '0', count_locked_quantity: '0', expired: false, count_locked: false,
  count_id: null, sale_eligible: true,
};
const pendingCount: Count = {
  id: 42, product_id: product.id, sku: product.sku, product_name: product.name, batch_id: 12,
  batch_code: 'early', expiry_date: '2027-01-01', recorded_quantity: '8', observed_quantity: '6',
  variance: '-2', status: 'pending', actor_name: 'Staff', submitted_at: '2026-12-08T12:00:00Z',
  decided_by_name: null, decided_at: null, movement_id: null,
};

function serveStock({ locked = false, reviewer = false } = {}) {
  let count: Count | undefined = locked ? pendingCount : undefined;
  let finishDecision: (() => void) | undefined;
  const session: Session = {
    user: { id: 2, username: 'staff', display_name: 'Staff', role: 'staff', active: true },
    capabilities: reviewer ? ['approve_counts'] : [], csrf_token: 'csrf',
  };
  request.mockImplementation(async (path, options) => {
    const currentBatch = count?.status === 'pending' ? {
      ...batch, available: '0', count_locked_quantity: '8', count_locked: true,
      count_id: count.id, sale_eligible: false,
    } : batch;
    switch (path) {
      case '/api/v1/auth/session': return session as never;
      case productsPath: return [product] as never;
      case movementsPath: return (options?.method === 'POST' ? {} : []) as never;
      case countsPath: return (count ? [count] : []) as never;
      case availabilityPath:
      case `${availabilityPath}?product_id=7`:
        return { policy_verified: true, scopes: [currentBatch] } as never;
      case `${suggestionsPath}?product_id=7`:
        return {
          policy_verified: true, candidates: [currentBatch],
          suggestion: currentBatch.sale_eligible ? currentBatch : null,
        } as never;
      case `${countsPath}/42/decision`:
        return await new Promise((resolve) => {
          finishDecision = () => {
            count = { ...pendingCount, status: 'rejected', decided_by_name: 'Staff' };
            resolve(count as never);
          };
        });
      default: throw new Error(`Unexpected request: ${path}`);
    }
  });
  return {
    resolveDecision: () => finishDecision?.(),
    unlock: () => { count = undefined; },
  };
}

function renderRoute(path: string) {
  window.history.replaceState(null, '', path);
  render(<App />);
}

async function openSale() {
  const trigger = await screen.findByRole('button', { name: 'Record movement' });
  await waitFor(() => expect(trigger).toHaveProperty('disabled', false));
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Record movement' });
  const form = within(dialog);
  const type = form.getByLabelText('Movement type');
  expect(document.activeElement).toBe(type);
  fireEvent.change(type, { target: { value: 'sale' } });
  fireEvent.change(form.getByLabelText('SKU'), { target: { value: '7' } });
  fireEvent.change(form.getByLabelText('Quantity'), { target: { value: '2' } });
  return { dialog, form, trigger };
}

beforeAll(() => {
  const { prototype } = HTMLDialogElement;
  prototype.showModal ??= function showModal() { this.open = true; };
  prototype.close ??= function close() { this.open = false; };
});

afterEach(() => {
  jest.resetAllMocks();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

/** 7cb3858ac3544c909e2016c8287b17c0 TASK-003 AC-003: a sale requires an explicit batch and keyboard focus stays in the dialog. */
test('requires the actual batch and does not post when using the suggestion', async () => {
  serveStock();
  renderRoute('/movements');
  const { dialog, form, trigger } = await openSale();
  const useBatch = await form.findByRole('button', { name: 'Use batch' });
  const batchSelect = form.getByLabelText('Batch');
  expect(batchSelect).toHaveProperty('value', '');
  fireEvent.click(form.getByRole('button', { name: 'Post movement' }));
  await form.findByText('Select the actual batch.');
  expect(document.activeElement).toBe(batchSelect);
  fireEvent.click(useBatch);
  expect(batchSelect).toHaveProperty('value', '12');
  expect(request.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);

  const post = form.getByRole('button', { name: 'Post movement' });
  post.focus();
  fireEvent.keyDown(post, { key: 'Tab' });
  expect(document.activeElement).toBe(form.getByRole('button', { name: 'Close dialog' }));
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

/** 7cb3858ac3544c909e2016c8287b17c0 TASK-003 AC-003: a blocked draft retains its inputs and can retry after a fresh read. */
test('revalidates and retries a locked sale without losing the actual batch or quantity', async () => {
  const { unlock } = serveStock({ locked: true });
  renderRoute('/movements');
  const { form } = await openSale();
  await form.findByText(/No eligible batch suggestion/);
  fireEvent.change(form.getByLabelText('Batch'), { target: { value: '12' } });
  expect(form.getByText(/Ask the owner or designated backup/)).toBeTruthy();
  fireEvent.click(form.getByRole('button', { name: 'Post movement' }));
  await waitFor(() => expect(form.getByRole('button', { name: 'Post movement' })
    .getAttribute('aria-disabled')).toBe('false'));
  expect(request.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);

  unlock();
  fireEvent.click(form.getByRole('button', { name: 'Revalidate stock' }));
  await form.findByRole('button', { name: 'Use batch' });
  expect(form.getByLabelText('Batch')).toHaveProperty('value', '12');
  expect(form.getByLabelText('Quantity')).toHaveProperty('value', '2');
  fireEvent.click(form.getByRole('button', { name: 'Post movement' }));
  expect(await screen.findByText('Movement posted.')).toBeTruthy();
  expect(request).toHaveBeenCalledWith(movementsPath, expect.objectContaining({
    method: 'POST', body: expect.stringContaining('"batch_id":12'),
  }));
});

/** 7cb3858ac3544c909e2016c8287b17c0 TASK-003 AC-003: a decision is explicit, remains pending until commit, and the next stock read is unlocked. */
test('refreshes count history and reads released stock after a backup approver decides', async () => {
  const { resolveDecision } = serveStock({ locked: true, reviewer: true });
  renderRoute('/counts');
  fireEvent.click(await screen.findByRole('button', { name: 'Review count #42' }));
  const dialog = screen.getByRole('dialog', { name: 'Review count #42' });
  const form = within(dialog);
  const decision = form.getByLabelText('Decision');
  const confirm = form.getByRole('button', { name: 'Confirm decision' });
  expect(document.activeElement).toBe(decision);
  fireEvent.click(confirm);
  await form.findByText('Choose whether to approve or reject this count.');
  expect(request.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);

  fireEvent.change(decision, { target: { value: 'reject' } });
  fireEvent.click(confirm);
  await form.findByText('Saving decision…');
  expect(confirm.getAttribute('aria-disabled')).toBe('true');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.getByRole('dialog')).toBe(dialog);
  expect(screen.getByText('Pending · Count locked')).toBeTruthy();
  resolveDecision();
  expect(await screen.findByRole('cell', { name: 'Rejected' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Review count #42' })).toBeNull();

  fireEvent.click(screen.getByRole('link', { name: 'Stock movements' }));
  const availability = within(await screen.findByRole('table', { name: 'Stock availability' }));
  const row = within(await availability.findByRole('row', { name: /early/ }));
  expect(row.getAllByRole('cell').map((cell) => cell.textContent).slice(-4)).toEqual(['8', '8', '0', '0']);
});

/** 7cb3858ac3544c909e2016c8287b17c0 TASK-003 AC-003: a waste link fills the exact scope but never posts it. */
test('prefills the actual waste batch without submitting a movement', async () => {
  serveStock();
  renderRoute('/movements?type=waste&product_id=7&batch_id=12');
  const form = within(await screen.findByRole('dialog', { name: 'Record movement' }));
  expect(form.getByLabelText('Movement type')).toHaveProperty('value', 'waste');
  expect(form.getByLabelText('SKU')).toHaveProperty('value', '7');
  await waitFor(() => expect(form.getByLabelText('Batch')).toHaveProperty('value', '12'));
  expect(form.getByLabelText('Quantity')).toHaveProperty('value', '');
  expect(request.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
});

/** 7cb3858ac3544c909e2016c8287b17c0 TASK-003 AC-003: a locked count is visible to staff without exposing the decision action. */
test('shows the lock without a review action for staff who cannot approve counts', async () => {
  serveStock({ locked: true });
  renderRoute('/counts');
  expect(await screen.findByText('Pending · Count locked')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Review count/ })).toBeNull();
});
