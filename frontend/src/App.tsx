import { useEffect, useState, useSyncExternalStore } from 'react';
import apiRequest, { productPickerPath } from './api/client';
import type { ProductPickerItem } from './api/client';
import DataTable from './components/DataTable';
import Feedback, { Badge, Notice } from './components/Feedback';
import SessionProvider, { useSession } from './features/access/SessionProvider';
import SignIn from './features/access/SignIn';
import Users from './features/access/Users';
import Catalog from './features/catalog/Catalog';
import Counts from './features/stock/Counts';
import Movements from './features/stock/Movements';
import { readWasteScope } from './features/stock/api';
import Suppliers from './features/suppliers/Suppliers';
import { useResource } from './features/WorkspaceControls';
import Workspace, { Icon } from './layout/Workspace';
import type { WorkspaceGroup } from './layout/Workspace';

const stockLinks = [
  { path: '/movements', label: 'Stock movements', icon: 'layers' },
  { path: '/counts', label: 'Physical counts', icon: 'chart' },
] as const;

const staffNavigation = [{
  label: 'Inventory',
  links: [
    { path: '/', label: 'Overview', icon: 'grid' },
    { path: '/products', label: 'Product picker', icon: 'box' },
    { path: '/batches', label: 'Stock batches', icon: 'layers' },
    ...stockLinks,
  ],
}] as const satisfies readonly WorkspaceGroup[];

const ownerNavigation = [{
  label: 'Inventory',
  links: [
    { path: '/', label: 'Overview', icon: 'grid' },
    { path: '/catalog', label: 'Catalog', icon: 'box' },
    { path: '/batches', label: 'Stock batches', icon: 'layers' },
    ...stockLinks,
  ],
}, {
  label: 'Management',
  links: [
    { path: '/suppliers', label: 'Suppliers', icon: 'people' },
    { path: '/reports', label: 'Reports', icon: 'chart' },
  ],
}, {
  label: 'Administration',
  links: [
    { path: '/users', label: 'Users', icon: 'people' },
    { path: '/system', label: 'System status', icon: 'pulse' },
  ],
}] as const satisfies readonly WorkspaceGroup[];

const pathEvent = 'smart-inventory:navigate';

function subscribePath(onChange: () => void) {
  window.addEventListener('popstate', onChange);
  window.addEventListener(pathEvent, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(pathEvent, onChange);
  };
}

function getLocation() {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  return `${path}${window.location.search}`;
}

function navigate(path: string, { replace = false, returnTo }: {
  replace?: boolean;
  returnTo?: string;
} = {}) {
  if (getLocation() !== path) {
    if (replace) {
      window.history.replaceState({ returnTo }, '', path);
    } else {
      window.history.pushState(null, '', path);
    }
    window.dispatchEvent(new Event(pathEvent));
  }
}

function ConnectionStatus() {
  const [attempt, setAttempt] = useState(0);
  const [health, setHealth] = useState<'checking' | 'available' | 'unavailable'>('checking');

  useEffect(() => {
    const controller = new AbortController();
    void apiRequest<{ status: 'ok' }>('/api/health', { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setHealth(result?.status === 'ok' ? 'available' : 'unavailable');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setHealth('unavailable');
      });
    return () => controller.abort();
  }, [attempt]);

  function retry() {
    setHealth('checking');
    setAttempt((previous) => previous + 1);
  }

  return (
    <section className="connection-card" aria-label="Connection status">
      <div className="connection-heading">
        <span className="feature-icon"><Icon name="pulse" /></span>
        <div><h2>Connection status</h2><p className="muted">Inventory service</p></div>
        {health === 'available' && <Badge tone="success">Online</Badge>}
        {health === 'unavailable' && <Badge tone="danger">Offline</Badge>}
      </div>
      {health === 'checking' && (
        <Feedback state={{ status: 'loading', message: 'Checking API availability…' }} />
      )}
      {health === 'available' && <Notice>API is available.</Notice>}
      {health === 'unavailable' && (
        <Feedback state={{
          status: 'error',
          message: 'API is unavailable. Check that the backend is running, then try again.',
          onRetry: retry,
        }} />
      )}
    </section>
  );
}

function AccountMenu() {
  const { state, signOut } = useSession();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  if (state.status !== 'signed-in') return null;
  const { user, capabilities } = state.session;

  async function logout() {
    if (pending) return;
    setError(false);
    setPending(true);
    try {
      await signOut();
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="account-menu">
      <span>{user.display_name}</span>
      <Badge>{user.role === 'owner' ? 'Owner' : 'Staff'}</Badge>
      {user.role === 'staff' && capabilities.includes('approve_counts') && <Badge>Backup approver</Badge>}
      <button type="button" className="button button--secondary" aria-disabled={pending}
        onClick={() => void logout()}>{pending ? 'Signing out…' : 'Sign out'}</button>
      {error && <Notice urgent>Could not sign out. Try again.</Notice>}
    </div>
  );
}

const pickerColumns = [
  { key: 'name', label: 'Product', render: (row: ProductPickerItem) => row.name },
  { key: 'sku', label: 'SKU', render: (row: ProductPickerItem) => row.sku },
  { key: 'unit', label: 'Unit', render: (row: ProductPickerItem) => row.unit },
  { key: 'tracking', label: 'Expiry tracking', render: (row: ProductPickerItem) => (
    row.expiry_tracked ? 'Tracked' : 'Not tracked'
  ) },
];

function ProductPicker() {
  const [search, setSearch] = useState('');
  const products = useResource<ProductPickerItem[]>(productPickerPath(search), 'Active products');
  return (
    <>
      <label className="form-field">Search by name or SKU
        <input type="search" maxLength={160} value={search}
          onChange={(event) => setSearch(event.target.value)} />
      </label>
      <DataTable label="Active products" rows={products.data ?? []} columns={pickerColumns}
        rowKey={(row) => row.id} state={products.state ?? (products.data?.length === 0 ? {
          status: 'empty', message: 'No matching active products.',
        } : undefined)} />
    </>
  );
}

function RoutedWorkspace() {
  const location = useSyncExternalStore(subscribePath, getLocation);
  const queryIndex = location.indexOf('?');
  const path = queryIndex === -1 ? location : location.slice(0, queryIndex);
  const { state, retry } = useSession();
  const signedIn = state.status === 'signed-in';
  const owner = signedIn && state.session.user.role === 'owner';
  const navigation = signedIn ? (owner ? ownerNavigation : staffNavigation) : [];

  useEffect(() => {
    if (state.status === 'signed-out' && path !== '/sign-in') {
      navigate('/sign-in', { replace: true, returnTo: location });
    } else if (signedIn && path === '/sign-in') {
      const returnTo: unknown = window.history.state?.returnTo;
      const groups: readonly WorkspaceGroup[] = owner ? ownerNavigation : staffNavigation;
      const canReturn = typeof returnTo === 'string'
        && groups.some(({ links }) => links.some((link) => link.path === returnTo.split('?')[0]));
      navigate(canReturn ? returnTo : '/', { replace: true });
    } else if (owner && path === '/products') {
      navigate('/catalog', { replace: true });
    }
  }, [location, owner, path, signedIn, state.status]);

  const groups: readonly WorkspaceGroup[] = navigation;
  const group = groups.find(({ links }) => links.some((link) => link.path === path));
  const page = group?.links.find((link) => link.path === path);
  const overview = signedIn && path === '/';
  const ownerPage = ownerNavigation.some(({ links }) => links.some((link) => link.path === path));
  let pageLabel = page?.label ?? (ownerPage ? 'Access unavailable' : 'Page not found');
  if (!signedIn || path === '/sign-in') pageLabel = 'Sign in';
  if (owner && path === '/products') pageLabel = 'Catalog';

  return (
    <Workspace navigation={navigation} path={path} pageLabel={pageLabel} onNavigate={navigate}
      identity={signedIn ? <AccountMenu /> : undefined}>
      <div className="workspace-page" key={path}>
        <div className={`page-intro${overview ? ' page-intro--hero' : ''}`}>
          <div>
            <p className="eyebrow">{group?.label ?? 'Inventory workspace'}</p>
            <h1 tabIndex={-1}>{overview ? 'Smart Inventory' : pageLabel}</h1>
            {overview && <p className="page-summary">Inventory and expiry management</p>}
            {overview && <p className="muted">Keep stock and shelf life in view, in one workspace.</p>}
          </div>
          {overview && <div className="hero-mark" aria-hidden="true"><Icon name="box" /></div>}
        </div>
        {state.status === 'loading' && <Feedback state={{ status: 'loading', message: 'Checking session…' }} />}
        {state.status === 'unavailable' && <Feedback state={{
          status: 'error', message: 'Sign-in service unavailable. Try again.', onRetry: retry,
        }} />}
        {state.status === 'signed-out' && path === '/sign-in' && <SignIn />}
        {owner && path === '/catalog' && <Catalog />}
        {owner && path === '/suppliers' && <Suppliers />}
        {owner && path === '/users' && <Users />}
        {owner && (overview || path === '/system') && <ConnectionStatus />}
        {signedIn && !owner && path === '/products' && <ProductPicker />}
        {signedIn && path === '/batches' && <Notice>Stock batch tracking is not connected yet.</Notice>}
        {signedIn && path === '/movements' && (
          <Movements key={location}
            wasteScope={readWasteScope(queryIndex === -1 ? '' : location.slice(queryIndex))} />
        )}
        {signedIn && path === '/counts' && <Counts />}
        {owner && path === '/reports' && <Notice>Inventory reporting is not connected yet.</Notice>}
        {signedIn && !page && path !== '/sign-in' && !(owner && path === '/products') && (
          <Notice>{ownerPage ? 'This page is only available to the owner.' : 'This page does not exist.'}</Notice>
        )}
      </div>
    </Workspace>
  );
}

export default function App() {
  return <SessionProvider><RoutedWorkspace /></SessionProvider>;
}
