import { useState } from 'react';
import type { Account } from '../../api/client';
import DataTable from '../../components/DataTable';
import Dialog from '../../components/Dialog';
import { Badge, Notice } from '../../components/Feedback';
import { Field, formText, saveRecord, useResource } from '../WorkspaceControls';
import { useSession } from './SessionProvider';

interface AccountList {
  users: Account[];
  backup_user_id: number | null;
}

type Editor = { kind: 'account'; row?: Account }
  | { kind: 'designation'; row: Account; revoke: boolean };

const usersPath = '/api/v1/users';

function accountPayload(data: FormData, isEdit: boolean) {
  const password = formText(data, 'password');
  return {
    username: formText(data, 'username').trim(),
    display_name: formText(data, 'display_name').trim(),
    active: formText(data, 'active') === 'true',
    ...(!isEdit || password ? { password } : {}),
  };
}

export default function Users() {
  const { request } = useSession();
  const accounts = useResource<AccountList>(usersPath, 'Users');
  const [editor, setEditor] = useState<Editor>();
  const [notice, setNotice] = useState('');
  const backup = accounts.data?.users.find(({ id }) => id === accounts.data?.backup_user_id);

  const columns = [
    { key: 'account', label: 'Account', render: (row: Account) => (
      <>{row.display_name}<br /><small>{row.username}</small></>
    ) },
    { key: 'role', label: 'Role', render: (row: Account) => row.role === 'owner' ? 'Owner' : 'Staff' },
    { key: 'approval', label: 'Count approval', render: (row: Account) => {
      if (row.role === 'owner') return <Badge tone="success">Owner approval</Badge>;
      return row.id === backup?.id ? <Badge tone="success">Backup approver</Badge> : 'No approval';
    } },
    { key: 'status', label: 'Status', render: (row: Account) => (
      <Badge tone={row.active ? 'success' : 'neutral'}>{row.active ? 'Active' : 'Inactive'}</Badge>
    ) },
    { key: 'actions', label: 'Actions', render: (row: Account) => {
      if (row.role === 'owner') return '—';
      const revoke = row.id === backup?.id;
      return (
        <div className="record-actions">
          <button type="button" className="button button--secondary" aria-label={`Edit ${row.display_name}`}
            onClick={() => setEditor({ kind: 'account', row })}>Edit</button>
          {row.active && (
            <button type="button" className="button button--secondary"
              aria-label={`${revoke ? 'Revoke backup for' : 'Designate'} ${row.display_name}`}
              onClick={() => setEditor({ kind: 'designation', row, revoke })}>
              {revoke ? 'Revoke backup' : 'Designate backup'}
            </button>
          )}
        </div>
      );
    } },
  ];

  function saved(message: string) {
    setNotice(message);
    accounts.reload();
  }

  function confirmation(row: Account, revoke: boolean) {
    if (revoke) {
      return `${row.display_name} loses count approval but keeps their staff access.`;
    }
    if (backup) {
      return `${row.display_name} replaces ${backup.display_name} as backup approver. Both remain staff.`;
    }
    return `${row.display_name} gains count approval and keeps their staff role.`;
  }

  return (
    <section aria-label="User management">
      <div className="section-heading">
        <h2>Named accounts</h2>
        <button type="button" className="button button--primary"
          onClick={() => setEditor({ kind: 'account' })}>Add user</button>
      </div>
      <Notice>{notice}</Notice>
      <DataTable label="Users" columns={columns} rows={accounts.data?.users ?? []}
        rowKey={(row) => row.id} state={accounts.state ?? (accounts.data?.users.length === 0 ? {
          status: 'empty', message: 'No users yet.',
        } : undefined)} />
      {editor?.kind === 'account' && (
        <Dialog title={editor.row ? 'Edit user' : 'Add user'} submitLabel="Save user"
          description={editor.row && editor.row.id === backup?.id
            ? 'Disabling this account also revokes its backup approval.' : undefined}
          onClose={() => setEditor(undefined)} onSubmit={(data) => saveRecord(request,
            editor.row ? `${usersPath}/${editor.row.id}` : usersPath, editor.row ? 'PATCH' : 'POST',
            accountPayload(data, Boolean(editor.row)), () => {
              saved(editor.row ? 'User updated.' : 'Staff user added.');
            })}>
          {(fields) => (
            <>
              <Field name="display_name" label="Display name" value={editor.row?.display_name}
                initial required error={fields.display_name} />
              <Field name="username" label="Username" value={editor.row?.username} required
                error={fields.username} />
              <Field name="password" label={editor.row ? 'New password (optional)' : 'Password'}
                kind="password" autoComplete="new-password" required={!editor.row}
                maxLength={256} error={fields.password} />
              <Field name="active" label="Account status" kind="select"
                value={String(editor.row?.active ?? true)} error={fields.active}
                options={[{ value: 'true', label: 'Active' }, { value: 'false', label: 'Inactive' }]} />
            </>
          )}
        </Dialog>
      )}
      {editor?.kind === 'designation' && (
        <Dialog title={editor.revoke ? `Revoke backup for ${editor.row.display_name}?`
          : `Designate ${editor.row.display_name} as backup?`}
          description={confirmation(editor.row, editor.revoke)}
          submitLabel={editor.revoke ? 'Revoke backup' : 'Designate backup'}
          onClose={() => setEditor(undefined)} onSubmit={() => saveRecord(request, `${usersPath}/backup`,
            'PUT', { user_id: editor.revoke ? null : editor.row.id }, () => {
              saved(editor.revoke ? 'Backup approval revoked.' : 'Backup approver updated.');
            })}>
          {() => null}
        </Dialog>
      )}
    </section>
  );
}
