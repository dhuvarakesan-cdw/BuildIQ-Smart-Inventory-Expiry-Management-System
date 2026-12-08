import apiRequest, { ApiError } from './client';

const originalFetch = globalThis.fetch;
const fetchMock = jest.fn();

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

/** 851f289aea264a1fb485debc1e765d72 TASK-001 AC-001: reads public health on the preview origin. */
test('reads the public health response using same-origin credentials', async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ status: 'ok' }) });

  await expect(apiRequest('/api/health')).resolves.toEqual({ status: 'ok' });

  expect(fetchMock).toHaveBeenCalledWith('/api/health', expect.objectContaining({
    method: 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
  }));
  const [, request] = fetchMock.mock.calls[0];
  expect(request.headers.get('Accept')).toBe('application/json');
  expect(request.headers.has('X-CSRF-Token')).toBe(false);
});

test.each([
  ['HEAD', 200, null],
  ['POST', 204, 'session-csrf'],
])('does not parse a response body for %s with status %i', async (method, status, csrfHeader) => {
  const json = jest.fn();
  fetchMock.mockResolvedValue({ ok: true, status, json });

  await expect(apiRequest('/api/health', { method, csrfToken: 'session-csrf' }))
    .resolves.toBeUndefined();

  expect(json).not.toHaveBeenCalled();
  const [, request] = fetchMock.mock.calls[0];
  expect(request.headers.get('X-CSRF-Token')).toBe(csrfHeader);
});

test('preserves a structured API error and its status', async () => {
  const body = { code: 'conflict', message: 'Duplicate record.', request_id: 'request-123' };
  fetchMock.mockResolvedValue({ ok: false, status: 409, json: async () => body });

  const result = apiRequest('/api/items');
  await expect(result).rejects.toBeInstanceOf(ApiError);
  await expect(result).rejects.toMatchObject({ status: 409, body });
});

test.each([
  ['a non-JSON response', async () => { throw new SyntaxError('Unexpected token'); }],
  ['JSON that does not match the error contract', async () => ({ message: 503 })],
])('uses a safe fallback for %s', async (_description, json) => {
  fetchMock.mockResolvedValue({ ok: false, status: 503, json });

  await expect(apiRequest('/api/items')).rejects.toMatchObject({
    name: 'ApiError',
    status: 503,
    body: { code: 'request_failed', message: 'Request failed (503).' },
  });
});

test.each(['https://example.com/api/health', '/api/../health/live'])(
  'rejects an invalid API path before sending a request: %s',
  async (path) => {
    await expect(apiRequest(path)).rejects.toThrow(TypeError);
    expect(fetchMock).not.toHaveBeenCalled();
  },
);
