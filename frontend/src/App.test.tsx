import { fireEvent, render, screen, within } from '@testing-library/react';
import App from './App';
import apiRequest, { ApiError } from './api/client';
import type { Account, Session } from './api/client';
import Dialog from './components/Dialog';

jest.mock('./api/client', () => ({
  __esModule: true,
  ...jest.requireActual<typeof import('./api/client')>('./api/client'),
  default: jest.fn(),
}));

const owner: Account = { id: 1, username: 'owner', display_name: 'Store Owner', role: 'owner', active: true };
const ownerSession: Session = { user: owner, capabilities: ['manage_users', 'approve_counts'], csrf_token: 'csrf' };
const staff: Account = { id: 2, username: 'sam', display_name: 'Sam Lee', role: 'staff', active: true };
const supplier = { id: 3, name: 'Green Farm', contact: 'Receiving', address: '20 Market Street' };
const product = {
  id: 4, name: 'Apples', sku: 'APP-1', category_id: 5, unit: 'case', expiry_tracked: true,
  active: true, description: 'Local fruit', min_stock: '2', purchase_price: '8.25',
  selling_price: '12.50', preferred_supplier_id: supplier.id,
};

function mockOwner(lookup: (path: string, options?: RequestInit) => unknown = () => undefined) {
  return jest.mocked(apiRequest).mockImplementation(async (path, options) => (
    path === '/api/v1/auth/session' ? ownerSession : lookup(path, options)
  ) as never);
}

function activate(button: HTMLElement) {
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button, { detail: 0 });
}

afterEach(() => {
  jest.resetAllMocks();
  window.history.replaceState(null, '', '/');
  window.sessionStorage.clear();
});

beforeAll(() => {
  const { prototype } = HTMLDialogElement;
  prototype.showModal ??= function showModal() { this.open = true; };
  prototype.close ??= function close() { this.open = false; };
});

/** 851f289aea264a1fb485debc1e765d72 TASK-001 AC-001: reports API health in the owner workspace. */
test('renders the owner workspace and reports a successful health response', async () => {
  const healthRequest = mockOwner(() => ({ status: 'ok' }));

  render(<App />);

  expect(await screen.findByRole('heading', { name: 'Smart Inventory' })).toBeTruthy();
  const connection = within(screen.getByRole('region', { name: 'Connection status' }));
  expect(await connection.findByText('API is available.')).toBeTruthy();
  expect(connection.getByRole('status').textContent).toBe('API is available.');
  expect(healthRequest).toHaveBeenCalledWith('/api/health', { signal: expect.any(AbortSignal) });
});

/** 851f289aea264a1fb485debc1e765d72 TASK-001 AC-001: reports an unavailable health API. */
test('reports an unavailable API when the health request fails', async () => {
  mockOwner(() => { throw new Error('Connection failed'); });

  render(<App />);

  expect(await screen.findByText(/^API is unavailable\./)).toBeTruthy();
});

/** 851f289aea264a1fb485debc1e765d72 TASK-001 AC-001: requires a health body to report success. */
test('does not report a successful health check without a body', async () => {
  mockOwner();

  render(<App />);

  expect(await screen.findByText(/^API is unavailable\./)).toBeTruthy();
});

/** 851f289aea264a1fb485debc1e765d72 TASK-002 AC-002: checks skip, route, and table focus. */
test('provides skip navigation, route focus, and a named keyboard-focusable table region', async () => {
  mockOwner(() => []);
  window.history.replaceState(null, '', '/suppliers');
  render(<App />);

  await screen.findByRole('heading', { name: 'Supplier directory' });
  const skip = screen.getByRole('link', { name: 'Skip to content' });
  skip.focus();
  fireEvent.click(skip);
  expect(document.activeElement).toBe(screen.getByRole('main'));

  const products = screen.getByRole('link', { name: 'Catalog' });
  products.focus();
  fireEvent.click(products);
  expect(products.getAttribute('aria-current')).toBe('page');
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Catalog' }));

  const region = screen.getByRole('region', { name: 'Product catalog' });
  expect(region.tabIndex).toBe(0);
  expect(within(region).getByRole('table', { name: 'Product catalog' })).toBeTruthy();
  expect(await screen.findByText('No products yet.')).toBeTruthy();
});

/** 851f289aea264a1fb485debc1e765d72 TASK-002 AC-002: checks error linkage, tab trap, and restoration. */
test('announces invalid input, preserves it, and restores the dialog trigger after Escape', async () => {
  window.history.replaceState(null, '', '/catalog');
  mockOwner((path, options) => {
    if (path === '/api/v1/categories') return [{ id: 5, name: 'Produce' }];
    if (options?.method === 'POST') {
      throw new ApiError(422, { code: 'invalid_input', message: 'Check the product.',
        field_errors: { 'body.name': ['Enter at least two characters.'] } });
    }
    return [];
  });
  render(<App />);

  await screen.findByRole('option', { name: 'Produce' });
  const trigger = screen.getByRole('button', { name: 'Add product' });
  trigger.focus();
  fireEvent.click(trigger);

  const dialog = within(screen.getByRole('dialog', { name: 'Add product' }));
  const input = dialog.getByRole<HTMLInputElement>('textbox', { name: 'Product name' });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: 'a' } });

  const apply = dialog.getByRole('button', { name: 'Save product' });
  apply.focus();
  fireEvent.click(apply);
  const error = await dialog.findByText('Enter at least two characters.');
  expect(error.getAttribute('role')).toBe('alert');
  expect(input.getAttribute('aria-describedby')).toBe(error.id);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(input.value).toBe('a');
  expect(document.activeElement).toBe(input);

  const close = dialog.getByRole('button', { name: 'Close dialog' });
  close.focus();
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
  expect(document.activeElement).toBe(apply);
  fireEvent.keyDown(apply, { key: 'Tab' });
  expect(document.activeElement).toBe(close);
  fireEvent.keyDown(close, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

/** 851f289aea264a1fb485debc1e765d72 TASK-002 AC-002: checks safe keyboard behavior during submit. */
test('blocks duplicate submission and Escape while a write is pending', async () => {
  let rejectWrite: (reason: Error) => void = () => {};
  const pending = new Promise<void>((_resolve, reject) => { rejectWrite = reject; });
  const onSubmit = jest.fn(() => pending);
  const onClose = jest.fn();
  render(
    <Dialog title="Edit item" submitLabel="Save" onSubmit={onSubmit} onClose={onClose}>
      {() => <input aria-label="Product name" name="product" defaultValue="Apples" />}
    </Dialog>,
  );

  const save = screen.getByRole('button', { name: 'Save' });
  fireEvent.click(save);
  expect(save.getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('status').textContent).toBe('Submitting…');
  fireEvent.click(save);
  fireEvent.keyDown(save, { key: 'Escape' });
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();

  rejectWrite(new Error('Offline'));
  expect(await screen.findByText('Could not complete the request. Try again.')).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Product name' }).value).toBe('Apples');
  fireEvent.keyDown(save, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

/** fc6a782f12c5436f876fbcaf1fc9009e TASK-003 AC-004: verifies focusable catalog writes and soft deactivation. */
test('adds, edits, and deactivates a product through the catalog dialogs', async () => {
  window.history.replaceState(null, '', '/catalog');
  let rows: typeof product[] = [];
  const request = mockOwner((path, options) => {
    if (path === '/api/v1/categories') return [{ id: 5, name: 'Produce' }];
    if (path === '/api/v1/suppliers') return [supplier];
    if (options?.method === 'POST' || options?.method === 'PATCH') {
      rows = [{ ...(rows[0] ?? product), ...JSON.parse(String(options.body)) }];
      return rows[0];
    }
    if (path === `/api/v1/products/${product.id}`) return rows[0];
    return rows;
  });
  render(<App />);
  expect(await screen.findByText('No products yet.')).toBeTruthy();
  activate(screen.getByRole('button', { name: 'Add product' }));
  const add = within(screen.getByRole('dialog', { name: 'Add product' }));
  const name = add.getByRole('textbox', { name: 'Product name' });
  expect(document.activeElement).toBe(name);
  fireEvent.change(name, { target: { value: 'Apples' } });
  fireEvent.change(add.getByRole('textbox', { name: 'SKU' }), { target: { value: 'APP-1' } });
  fireEvent.change(add.getByRole('combobox', { name: 'Category' }), { target: { value: '5' } });
  fireEvent.change(add.getByRole('textbox', { name: 'Unit' }), { target: { value: 'case' } });
  activate(add.getByRole('button', { name: 'Save product' }));

  activate(await screen.findByRole('button', { name: 'Edit product Apples' }));
  const edit = within(screen.getByRole('dialog', { name: 'Edit product' }));
  fireEvent.change(edit.getByRole('textbox', { name: 'Product name' }), { target: { value: 'Pears' } });
  activate(edit.getByRole('button', { name: 'Save product' }));

  const view = await screen.findByRole('button', { name: 'View product Pears' });
  activate(view);
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Pears' }));
  expect(await screen.findByText(/^Batch stock is unavailable/)).toBeTruthy();
  activate(screen.getByRole('button', { name: 'Back to list' }));
  expect(document.activeElement).toBe(view);

  activate(screen.getByRole('button', { name: 'Deactivate Pears' }));
  const deactivate = within(screen.getByRole('dialog', { name: 'Deactivate Pears?' }));
  expect(deactivate.getByText(/history is preserved/)).toBeTruthy();
  activate(deactivate.getByRole('button', { name: 'Deactivate product' }));
  expect(await within(screen.getByRole('table', { name: 'Product catalog' })).findByText('Inactive')).toBeTruthy();
  expect(request).toHaveBeenCalledWith(`/api/v1/products/${product.id}`, expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ active: false }), csrfToken: 'csrf',
  }));
});

/** fc6a782f12c5436f876fbcaf1fc9009e TASK-003 AC-004: verifies focus and distinct receipt read outcomes. */
test('reviews linked products and receipts, distinguishing unavailable, error, and empty responses', async () => {
  window.history.replaceState(null, '', '/suppliers');
  let purchaseReads = 0;
  mockOwner((path) => {
    if (path === '/api/v1/suppliers') return [supplier];
    if (path === '/api/v1/products') return [product];
    purchaseReads += 1;
    if (purchaseReads === 1) throw new ApiError(503, { code: 'busy', message: 'Busy.' });
    if (purchaseReads === 2) throw new ApiError(500, { code: 'unexpected', message: 'Unexpected error.' });
    if (purchaseReads === 3) return [];
    return [{ sku: 'APP-1', batch: 'B17', quantity: '4', unit_cost: '8.25',
      posted_at: '2026-12-08T12:00:00Z', reference: 'Receipt 17' }];
  });
  render(<App />);
  const trigger = await screen.findByRole('button', { name: 'View purchases for Green Farm' });
  activate(trigger);
  const review = within(screen.getByRole('region', { name: 'Purchases for Green Farm' }));
  expect(document.activeElement).toBe(review.getByRole('heading', { name: 'Purchases for Green Farm' }));
  expect(await review.findByText('Apples (APP-1)')).toBeTruthy();
  expect((await review.findByText(/^Purchase history unavailable/)).getAttribute('role')).toBe('alert');
  activate(review.getByRole('button', { name: 'Retry' }));
  expect((await review.findByText(/^Could not load Purchase history/)).getAttribute('role')).toBe('alert');
  activate(review.getByRole('button', { name: 'Retry' }));
  expect((await review.findByText(/^No posted receipts/)).getAttribute('role')).toBe('status');
  activate(review.getByRole('button', { name: 'Back to list' }));
  expect(document.activeElement).toBe(trigger);
  activate(trigger);
  expect(await within(screen.getByRole('table', { name: 'Posted receipts' })).findByText('Receipt 17')).toBeTruthy();
});

/** fc6a782f12c5436f876fbcaf1fc9009e TASK-003 AC-004: verifies confirmed backup replacement and revocation. */
test('names the replaced backup and updates approval without changing staff roles', async () => {
  window.history.replaceState(null, '', '/users');
  const replacement = { ...staff, id: 3, username: 'chris', display_name: 'Chris Patel' };
  let backupId: number | null = staff.id;
  mockOwner((_path, options) => {
    if (options?.method === 'PUT') {
      backupId = JSON.parse(String(options.body)).user_id;
      return { user_id: backupId };
    }
    return { users: [owner, staff, replacement], backup_user_id: backupId };
  });
  render(<App />);
  activate(await screen.findByRole('button', { name: 'Designate Chris Patel' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Designate Chris Patel as backup?' }));
  expect(dialog.getByText('Chris Patel replaces Sam Lee as backup approver. Both remain staff.')).toBeTruthy();
  activate(dialog.getByRole('button', { name: 'Designate backup' }));

  const revoke = await screen.findByRole('button', { name: 'Revoke backup for Chris Patel' });
  const row = within(revoke.closest('tr')!);
  expect(row.getByText('Backup approver')).toBeTruthy();
  expect(row.getByText('Staff')).toBeTruthy();
  activate(revoke);
  const confirmation = within(screen.getByRole('dialog', { name: 'Revoke backup for Chris Patel?' }));
  activate(confirmation.getByRole('button', { name: 'Revoke backup' }));
  expect(await screen.findByRole('button', { name: 'Designate Chris Patel' })).toBeTruthy();
  expect(backupId).toBeNull();
});

test('renews a session with tab-scoped CSRF and keeps a backup out of owner routes', async () => {
  window.history.replaceState(null, '', '/users');
  window.sessionStorage.setItem('smart-inventory:csrf', 'csrf');
  const request = jest.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === '/api/v1/auth/session') {
      throw new ApiError(401, { code: 'unauthorized', message: 'Sign in required.' });
    }
    if (path === '/api/v1/auth/renew') {
      return { user: staff, capabilities: ['approve_counts'], csrf_token: 'csrf' } as never;
    }
    return undefined;
  });

  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Access unavailable' })).toBeTruthy();
  expect(screen.getByText('Backup approver')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Product picker' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Users' })).toBeNull();
  expect(request.mock.calls.some(([path]) => path === '/api/v1/users')).toBe(false);
  expect(request).toHaveBeenCalledWith('/api/v1/auth/renew', { method: 'POST', csrfToken: 'csrf' });
  activate(screen.getByRole('button', { name: 'Sign out' }));
  expect(await screen.findByRole('textbox', { name: 'Username' })).toBeTruthy();
  expect(window.sessionStorage.getItem('smart-inventory:csrf')).toBeNull();
});

test('signs an owner in and returns to the originally requested route', async () => {
  window.history.replaceState(null, '', '/suppliers');
  const request = jest.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === '/api/v1/auth/session') {
      throw new ApiError(401, { code: 'unauthenticated', message: 'Sign in required.' });
    }
    return (path === '/api/v1/auth/login' ? ownerSession : []) as never;
  });
  render(<App />);
  const username = await screen.findByRole('textbox', { name: 'Username' });
  expect(window.location.pathname).toBe('/sign-in');
  fireEvent.change(username, { target: { value: 'owner' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'example-password' } });
  activate(screen.getByRole('button', { name: 'Sign in' }));
  expect(await screen.findByRole('heading', { name: 'Supplier directory' })).toBeTruthy();
  expect(request).toHaveBeenCalledWith('/api/v1/auth/login', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ username: 'owner', password: 'example-password' }),
  }));
});
