import { fireEvent, render, screen, within } from '@testing-library/react';
import apiRequest, { ApiError } from '../../api/client';
import type { Account, Session } from '../../api/client';
import SessionProvider, { useSession } from './SessionProvider';
import Users from './Users';

jest.mock('../../api/client', () => ({
  __esModule: true,
  ...jest.requireActual<typeof import('../../api/client')>('../../api/client'),
  default: jest.fn(),
}));

const usersPath = '/api/v1/users';
const owner: Account = {
  id: 1, username: 'owner', display_name: 'Store Owner', role: 'owner', active: true,
};
const staff: Account = {
  id: 2, username: 'sam', display_name: 'Sam Lee', role: 'staff', active: true,
};
const session: Session = {
  user: owner, capabilities: ['manage_users', 'approve_counts'], csrf_token: 'test-csrf',
};
const deniedMessage = 'You do not have permission for this action.';
const request = jest.mocked(apiRequest);

function SignedInUsers() {
  const { state } = useSession();
  return state.status === 'signed-in' ? <Users /> : null;
}

function renderUsers(handler: (path: string, options?: RequestInit) => unknown) {
  request.mockImplementation(async (path, options) => (
    path === '/api/v1/auth/session' ? session : handler(path, options)
  ) as never);
  render(<SessionProvider><SignedInUsers /></SessionProvider>);
}

function accountRow(displayName: string) {
  return screen.findByRole('row', { name: new RegExp(displayName) });
}

beforeAll(() => {
  const { prototype } = HTMLDialogElement;
  prototype.showModal ??= function showModal() { this.open = true; };
  prototype.close ??= function close() { this.open = false; };
});

afterEach(() => {
  jest.resetAllMocks();
  window.sessionStorage.clear();
});

/** fc6a782f12c5436f876fbcaf1fc9009e TASK-004 AC-005: submits only permitted account fields. */
test('creates staff and edits status without sending a blank password or a role', async () => {
  let accounts: Account[] = [owner];
  renderUsers((path, options) => {
    if (path === usersPath && options?.method === 'POST') {
      accounts = [owner, staff];
      return staff;
    }
    if (path === `${usersPath}/${staff.id}` && options?.method === 'PATCH') {
      const inactive = { ...staff, active: false };
      accounts = [owner, inactive];
      return inactive;
    }
    return { users: accounts, backup_user_id: null };
  });

  const ownerRow = within(await accountRow(owner.display_name));
  expect(ownerRow.queryByRole('button')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Add user' }));
  const create = within(screen.getByRole('dialog', { name: 'Add user' }));
  fireEvent.change(create.getByLabelText('Display name'), { target: { value: ' Sam Lee ' } });
  fireEvent.change(create.getByLabelText('Username'), { target: { value: ' sam ' } });
  const examplePassword = 'sample-form-value';
  fireEvent.change(create.getByLabelText('Password'), { target: { value: examplePassword } });
  fireEvent.click(create.getByRole('button', { name: 'Save user' }));
  const addedRow = within(await accountRow(staff.display_name));
  expect(request).toHaveBeenCalledWith(usersPath, expect.objectContaining({
    method: 'POST', csrfToken: session.csrf_token,
    body: JSON.stringify({
      username: 'sam', display_name: 'Sam Lee', active: true, password: examplePassword,
    }),
  }));

  fireEvent.click(addedRow.getByRole('button', { name: 'Edit Sam Lee' }));
  const edit = within(screen.getByRole('dialog', { name: 'Edit user' }));
  expect(edit.getByLabelText('New password (optional)')).toHaveProperty('value', '');
  fireEvent.change(edit.getByLabelText('Account status'), { target: { value: 'false' } });
  fireEvent.click(edit.getByRole('button', { name: 'Save user' }));
  expect(await screen.findByText('User updated.')).toBeTruthy();
  expect(await screen.findByRole('cell', { name: 'Inactive' })).toBeTruthy();
  expect(request).toHaveBeenCalledWith(`${usersPath}/${staff.id}`, expect.objectContaining({
    method: 'PATCH', csrfToken: session.csrf_token,
    body: JSON.stringify({ username: 'sam', display_name: 'Sam Lee', active: false }),
  }));
  expect(screen.queryByRole('button', { name: 'Designate Sam Lee' })).toBeNull();
});

/** fc6a782f12c5436f876fbcaf1fc9009e TASK-004 AC-005: cancel and denial preserve approval UI. */
test('requires confirmation and does not optimistically revoke approval on a 403', async () => {
  renderUsers((path) => {
    if (path === `${usersPath}/backup`) {
      throw new ApiError(403, { code: 'unauthorized', message: deniedMessage });
    }
    return { users: [owner, staff], backup_user_id: staff.id };
  });

  const revoke = await screen.findByRole('button', { name: 'Revoke backup for Sam Lee' });
  fireEvent.click(revoke);
  const dialogName = 'Revoke backup for Sam Lee?';
  const confirmation = within(screen.getByRole('dialog', { name: dialogName }));
  expect(confirmation.getByText('Sam Lee loses count approval but keeps their staff access.'))
    .toBeTruthy();
  fireEvent.click(confirmation.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog', { name: dialogName })).toBeNull();
  expect(request.mock.calls.filter(([path]) => path === `${usersPath}/backup`)).toHaveLength(0);

  fireEvent.click(revoke);
  const reopened = within(screen.getByRole('dialog', { name: dialogName }));
  fireEvent.click(reopened.getByRole('button', { name: 'Revoke backup' }));
  await reopened.findByText(deniedMessage);
  expect(reopened.getByRole('alert').textContent).toBe(deniedMessage);
  expect(request).toHaveBeenCalledWith(`${usersPath}/backup`, expect.objectContaining({
    method: 'PUT', csrfToken: session.csrf_token, body: JSON.stringify({ user_id: null }),
  }));
  expect(request.mock.calls.filter(([path]) => path === usersPath)).toHaveLength(1);
  expect(within(await accountRow(staff.display_name)).getByText('Backup approver')).toBeTruthy();
  expect(screen.queryByText('Backup approval revoked.')).toBeNull();
});

/** fc6a782f12c5436f876fbcaf1fc9009e TASK-004 AC-005: a denied read renders no account data. */
test('shows a denied directory read without displaying accounts', async () => {
  renderUsers(() => {
    throw new ApiError(403, { code: 'unauthorized', message: deniedMessage });
  });
  expect(await screen.findByText(`Could not load Users: ${deniedMessage}`)).toBeTruthy();
  expect(screen.queryByRole('row', { name: /Store Owner|Sam Lee/ })).toBeNull();
  expect(screen.queryByText('Backup approver')).toBeNull();
});
