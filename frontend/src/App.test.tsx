import { render, screen, waitFor } from '@testing-library/react';
import App from './App';
import apiRequest from './api/client';

jest.mock('./api/client');

afterEach(() => {
  jest.resetAllMocks();
});

/** 851f289aea264a1fb485debc1e765d72 TASK-001 AC-001: renders the preview and reports API health. */
test('renders the preview and reports a successful health response', async () => {
  const healthRequest = jest.mocked(apiRequest).mockResolvedValue({ status: 'ok' });

  render(<App />);

  expect(screen.getByRole('heading', { name: 'Smart Inventory' })).toBeTruthy();
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('API is available.'));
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
