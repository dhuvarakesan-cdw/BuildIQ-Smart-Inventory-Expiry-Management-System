import { expect, type APIResponse, type Response } from '@playwright/test';
import { accessCookie, api, catalogURL, csrf, database, login, prepare, rateTimer, recordsFor, renewalCookie,
  responseBody, setServerTime, test } from '../../support/catalog';

const record = recordsFor('FAC-004');
const tag = ['@FEAT-001', '@FAC-004'];
const morgan = record('loginInputs', 'morgan-login');
const settings = record('authSettings', 'controlled-session-settings');
const renewalClock = record('clocks', 'renewal-clock');

function noIssuedCookies(response: APIResponse) {
  expect(response.headersArray().some(({ name }) => name.toLowerCase() === 'set-cookie')).toBe(false);
}

test('Sign-in issues secure cookies and a write requires CSRF proof', { tag }, async ({ page }) => {
  let loginResponse: Response;
  let denied: APIResponse;
  let credentials: string[] = [];
  let categories: unknown;

  await test.step('Given Morgan has an enabled owner account and opens sign-in over HTTPS', async () => {
    prepare('FAC-004');
    await page.goto('/sign-in');
    await expect(page).toHaveURL(`${catalogURL}/sign-in`);
    await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
  });
  await test.step('When Morgan signs in with valid credentials', async () => {
    await page.getByLabel('Username', { exact: true }).fill(morgan.username);
    await page.getByLabel('Password', { exact: true }).fill(morgan.password);
    [loginResponse] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${catalogURL}${api}/auth/login` && response.request().method() === 'POST'),
      page.getByRole('button', { name: 'Sign in', exact: true }).click(),
    ]);
    expect(loginResponse.status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Smart Inventory', level: 1 })).toBeVisible();
  });
  await test.step('Then the access and renewal cookies are Secure, HttpOnly and SameSite Strict', async () => {
    const cookies = await page.context().cookies(catalogURL);
    for (const name of [accessCookie, renewalCookie]) {
      const cookie = cookies.find((item) => item.name === name);
      expect(cookie).toMatchObject({ name, secure: true, httpOnly: true, sameSite: 'Strict' });
      expect(Boolean(cookie?.value)).toBe(true);
      if (cookie) credentials.push(cookie.value);
    }
  });
  await test.step('And Morgan can open the authenticated session without credentials being exposed in the response body', async () => {
    const response = await page.request.get(`${api}/auth/session`);
    expect(await responseBody(response, 200)).toMatchObject({ user: { username: morgan.username, role: 'owner' } });
    credentials = [...credentials, morgan.password];
    for (const body of [await loginResponse.text(), await response.text()]) {
      expect(credentials.some((secret) => body.includes(secret)), 'Response contains no password or session cookie value').toBe(false);
      expect(Object.keys(JSON.parse(body)).sort()).toEqual(['capabilities', 'csrf_token', 'user']);
    }
  });
  await test.step('When Morgan submits a valid category create request with the session cookies but without CSRF proof', async () => {
    categories = await responseBody(await page.request.get(`${api}/categories`), 200);
    denied = await page.request.post(`${api}/categories`, {
      headers: { Origin: catalogURL }, data: record('categoryInputs', 'new-loose-tea-category'),
    });
  });
  await test.step('Then the request is forbidden and the category is not created', async () => {
    expect(denied.status()).toBe(record('expectedDenials', 'missing-csrf-denial').status);
    expect(await responseBody(await page.request.get(`${api}/categories`), 200)).toEqual(categories);
  });
});

test('The server rejects the original access token at five minutes', { tag }, async ({ request }) => {
  const clock = record('clocks', 'access-expiry-clock');
  let originalCookie: string;
  let result: APIResponse;

  await test.step('Given Morgan signs in at noon UTC on November 3, 2026', async () => {
    prepare('FAC-004');
    setServerTime(clock.issued_at);
    await login(request, morgan);
    const token = (await request.storageState()).cookies.find(({ name }) => name === accessCookie)?.value;
    expect(Boolean(token)).toBe(true);
    originalCookie = `${accessCookie}=${token}`;
  });
  await test.step('When Morgan presents the original access token four minutes and 59 seconds after sign-in', async () => {
    setServerTime(clock.last_valid_at);
    result = await request.get(`${api}/auth/session`, { headers: { Cookie: originalCookie } });
  });
  await test.step('Then the session request succeeds', async () => {
    expect(await responseBody(result, 200)).toMatchObject({ user: { username: morgan.username } });
  });
  await test.step('When Morgan presents the same token exactly five minutes after sign-in without renewing', async () => {
    setServerTime(clock.expires_at);
    result = await request.get(`${api}/auth/session`, { headers: { Cookie: originalCookie } });
  });
  await test.step('Then the server rejects it as unauthorized', async () => {
    expect(result.status()).toBe(record('expectedDenials', 'expired-access-denial').status);
  });
});

test('A disabled account cannot renew an existing session', { tag }, async ({ page, request }) => {
  const dana = record('loginInputs', 'dana-login');
  let session: Awaited<ReturnType<typeof login>>;
  let renewal: APIResponse;

  await test.step('Given Dana signs in while the account is enabled', async () => {
    prepare('FAC-004', { enableDana: true });
    setServerTime(renewalClock.issued_at);
    session = await login(page.request, dana);
    expect(session.user).toMatchObject({ username: dana.username, active: true });
  });
  await test.step('And Morgan disables Dana before the renewal credential expires', async () => {
    setServerTime(renewalClock.account_changed_at);
    const owner = await login(request, morgan);
    const { user_id: userId, input } = record('accountUpdates', 'disable-dana-before-renewal');
    const account = await responseBody(await request.patch(`${api}/users/${userId}`, { data: input, headers: csrf(owner) }), 200);
    expect(account).toMatchObject({ username: dana.username, active: false });
  });
  await test.step('When Dana requests renewal with the existing renewal cookie and valid CSRF proof', async () => {
    setServerTime(renewalClock.renew_at);
    expect((await page.context().cookies()).some(({ name }) => name === renewalCookie)).toBe(true);
    renewal = await page.request.post(`${api}/auth/renew`, { headers: csrf(session) });
  });
  await test.step('Then renewal is unauthorized and no new session cookies are issued', async () => {
    expect(renewal.status()).toBe(record('expectedDenials', 'disabled-renewal-denial').status);
    noIssuedCookies(renewal);
  });
});

test('Renewal reflects the current role and approval authority', { tag }, async ({ request }) => {
  const transfer = record('roleStates', 'casey-replaces-morgan-as-owner');
  let session: Awaited<ReturnType<typeof login>>;
  let renewal: APIResponse;

  await test.step('Given Morgan signs in as owner and Riley is the designated backup', async () => {
    prepare('FAC-004', { backup: true });
    setServerTime(renewalClock.issued_at);
    session = await login(request, morgan);
    expect(session.user.role).toBe('owner');
    const accounts = await responseBody(await request.get(`${api}/users`), 200);
    expect(accounts.backup_user_id).toBe(record('backupDesignations', 'riley-is-backup').user_id);
  });
  await test.step('And an operator transfers ownership from Morgan to Casey in the controlled test environment', async () => {
    setServerTime(renewalClock.account_changed_at);
    database('transfer', transfer.accounts);
  });
  await test.step('When Morgan renews the existing session with valid CSRF proof', async () => {
    setServerTime(renewalClock.renew_at);
    renewal = await request.post(`${api}/auth/renew`, { headers: csrf(session) });
  });
  await test.step('Then the new session identifies Morgan as staff without user management or count approval authority', async () => {
    const expected = {
      user: { username: morgan.username, role: transfer.expected_renewed_role },
      capabilities: transfer.expected_renewed_capabilities,
    };
    expect(await responseBody(renewal, 200)).toMatchObject(expected);
    expect(await responseBody(await request.get(`${api}/auth/session`), 200)).toMatchObject(expected);
  });
  await test.step('And the renewed access cookie cannot be used to list users', async () => {
    const result = await request.get(`${api}/users`);
    const error = await responseBody(result, record('expectedDenials', 'renewed-staff-user-list-denial').status);
    expect(error.code).toBe('unauthorized');
    expect(Object.keys(error).every((key) => ['code', 'message', 'request_id'].includes(key))).toBe(true);
  });
});

test('Sign-in throttles known and unknown usernames without disclosing existence', { tag }, async ({ request }) => {
  const attempts = [record('loginInputs', 'casey-invalid-login'), record('loginInputs', 'unknown-invalid-login')];
  const clock = record('clocks', 'login-throttle-clock');
  const failures: APIResponse[] = [];
  const throttled: APIResponse[] = [];
  let tick: ReturnType<typeof rateTimer>;
  let started: number;

  async function checkGeneric(responses: APIResponse[], status: number, code: string) {
    const messages = [];
    for (const response of responses) {
      const error = await responseBody(response, status);
      expect(error.code).toBe(code);
      expect(error.message).toEqual(expect.any(String));
      messages.push(error.message);
      expect(Object.keys(error).every((key) => ['code', 'message', 'request_id'].includes(key))).toBe(true);
      noIssuedCookies(response);
    }
    expect(new Set(messages).size).toBe(1);
    expect(attempts.some(({ username }) => messages[0].toLowerCase().includes(username))).toBe(false);
  }

  await test.step('Given the sign-in limit is two attempts per username within one minute', async () => {
    prepare('FAC-004');
    tick = rateTimer();
    started = performance.now();
  });
  await test.step('When two failed attempts are made for Casey\'s username and two for an unregistered username within that minute', async () => {
    for (const seconds of clock.rate_clock_failed_attempts_seconds) {
      tick(seconds);
      for (const data of attempts) failures.push(await request.post(`${api}/auth/login`, { data }));
    }
  });
  await test.step('Then all failed attempts have the same generic unauthorized status and message', async () => {
    await checkGeneric(failures, record('expectedDenials', 'failed-sign-in-denial').status, 'unauthenticated');
  });
  await test.step('When another incorrect attempt is made for each username within the same minute', async () => {
    tick(clock.rate_clock_throttled_attempt_seconds);
    for (const data of attempts) throttled.push(await request.post(`${api}/auth/login`, { data }));
    expect(performance.now() - started).toBeLessThan(settings.login_window_seconds * 1_000);
  });
  await test.step('Then both attempts receive the same generic rate-limit status and message', async () => {
    await checkGeneric(throttled, record('expectedDenials', 'throttled-sign-in-denial').status, 'rate_limited');
  });
  await test.step('And neither response confirms whether the account exists or starts a session', async () => {
    for (const response of throttled) {
      const body = await response.text();
      expect(attempts.some(({ username }) => body.toLowerCase().includes(username))).toBe(false);
      noIssuedCookies(response);
    }
    expect((await request.storageState()).cookies).toEqual([]);
  });
});
