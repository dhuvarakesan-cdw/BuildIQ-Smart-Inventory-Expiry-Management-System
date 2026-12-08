import { fireEvent, render, screen, within } from '@testing-library/react';
import App from './App';
import apiRequest from './api/client';
import Dialog from './components/Dialog';

jest.mock('./api/client');

afterEach(() => {
  jest.resetAllMocks();
  window.history.replaceState(null, '', '/');
});

beforeAll(() => {
  const { prototype } = HTMLDialogElement;
  prototype.showModal ??= function showModal() { this.open = true; };
  prototype.close ??= function close() { this.open = false; };
});

/** 851f289aea264a1fb485debc1e765d72 TASK-001 AC-001: renders the preview and reports API health. */
test('renders the preview and reports a successful health response', async () => {
  const healthRequest = jest.mocked(apiRequest).mockResolvedValue({ status: 'ok' });

  render(<App />);

  expect(screen.getByRole('heading', { name: 'Smart Inventory' })).toBeTruthy();
  const connection = within(screen.getByRole('region', { name: 'Connection status' }));
  expect(await connection.findByText('API is available.')).toBeTruthy();
  expect(connection.getByRole('status').textContent).toBe('API is available.');
  expect(healthRequest).toHaveBeenCalledWith('/api/health', { signal: expect.any(AbortSignal) });
});

/** 851f289aea264a1fb485debc1e765d72 TASK-001 AC-001: reports an unavailable health API. */
test('reports an unavailable API when the health request fails', async () => {
  jest.mocked(apiRequest).mockRejectedValue(new Error('Connection failed'));

  render(<App />);

  expect(await screen.findByText(/^API is unavailable\./)).toBeTruthy();
});

/** 851f289aea264a1fb485debc1e765d72 TASK-001 AC-001: requires a health body to report success. */
test('does not report a successful health check without a body', async () => {
  jest.mocked(apiRequest).mockResolvedValue(undefined);

  render(<App />);

  expect(await screen.findByText(/^API is unavailable\./)).toBeTruthy();
});

/** 851f289aea264a1fb485debc1e765d72 TASK-002 AC-002: checks skip, route, and table focus. */
test('provides skip navigation, route focus, and a named keyboard-focusable table region', () => {
  window.history.replaceState(null, '', '/suppliers');
  render(<App />);

  const skip = screen.getByRole('link', { name: 'Skip to content' });
  skip.focus();
  fireEvent.click(skip);
  expect(document.activeElement).toBe(screen.getByRole('main'));

  const products = screen.getByRole('link', { name: 'Products' });
  products.focus();
  fireEvent.click(products);
  expect(products.getAttribute('aria-current')).toBe('page');
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Products' }));

  const region = screen.getByRole('region', { name: 'Inventory preview' });
  expect(region.tabIndex).toBe(0);
  expect(within(region).getByRole('table', { name: 'Inventory preview' })).toBeTruthy();
});

/** 851f289aea264a1fb485debc1e765d72 TASK-002 AC-002: checks error linkage, tab trap, and restoration. */
test('announces invalid input, preserves it, and restores the dialog trigger after Escape', async () => {
  window.history.replaceState(null, '', '/products');
  render(<App />);

  const trigger = screen.getByRole('button', { name: 'Filter inventory' });
  trigger.focus();
  fireEvent.click(trigger);

  const dialog = within(screen.getByRole('dialog', { name: 'Filter inventory' }));
  const input = dialog.getByRole<HTMLInputElement>('textbox', { name: 'Product name or SKU' });
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: 'a' } });

  const apply = dialog.getByRole('button', { name: 'Apply filter' });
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
