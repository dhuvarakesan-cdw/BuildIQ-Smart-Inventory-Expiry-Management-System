interface ErrorBody {
  code: string;
  message: string;
  field_errors?: Record<string, string[]>;
  details?: unknown;
  request_id?: string;
}

interface ApiOptions extends RequestInit {
  csrfToken?: string;
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: ErrorBody) {
    super(body.message);
    this.name = 'ApiError';
  }
}

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS', 'TRACE']);

function isErrorBody(value: unknown): value is ErrorBody {
  return typeof value === 'object' && value !== null
    && 'code' in value && typeof value.code === 'string'
    && 'message' in value && typeof value.message === 'string';
}

export default async function apiRequest<Result>(
  path: string,
  { csrfToken, headers: suppliedHeaders, method = 'GET', ...options }: ApiOptions = {},
): Promise<Result | undefined> {
  const { origin } = window.location;
  const target = new URL(path, origin);
  if (!path.startsWith('/api/') || target.origin !== origin || !target.pathname.startsWith('/api/')) {
    throw new TypeError('Expected a same-origin /api/ path.');
  }

  const headers = new Headers(suppliedHeaders);
  headers.set('Accept', 'application/json');
  if (csrfToken && !safeMethods.has(method.toUpperCase())) {
    headers.set('X-CSRF-Token', csrfToken);
  }

  const response = await fetch(`${target.pathname}${target.search}`, {
    ...options,
    method,
    headers,
    credentials: 'same-origin',
    mode: 'same-origin',
    redirect: 'error',
  });

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    throw new ApiError(response.status, isErrorBody(body) ? body : {
      code: 'request_failed',
      message: `Request failed (${response.status}).`,
    });
  }

  if (response.status === 204 || method.toUpperCase() === 'HEAD') {
    return undefined;
  }
  return response.json() as Promise<Result>;
}
