import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import apiRequest from './api/client';
import DataTable from './components/DataTable';
import Dialog from './components/Dialog';
import Feedback, { Badge, FieldError, Notice } from './components/Feedback';
import Workspace, { Icon } from './layout/Workspace';
import type { WorkspaceGroup } from './layout/Workspace';

const navigation = [
  {
    label: 'Inventory',
    links: [
      { path: '/', label: 'Overview', icon: 'grid' },
      { path: '/products', label: 'Products', icon: 'box' },
      { path: '/batches', label: 'Stock batches', icon: 'layers' },
    ],
  },
  {
    label: 'Management',
    links: [
      { path: '/suppliers', label: 'Suppliers', icon: 'people' },
      { path: '/reports', label: 'Reports', icon: 'chart' },
    ],
  },
  {
    label: 'Administration',
    links: [{ path: '/system', label: 'System status', icon: 'pulse' }],
  },
] as const satisfies readonly WorkspaceGroup[];

const previewDescriptions = new Map([
  ['/batches', 'Dated stock and balances will appear here once stock tracking is connected.'],
  ['/suppliers', 'Supplier records will appear here once the supplier directory is connected.'],
  ['/reports', 'Reports will appear here once inventory reporting is connected.'],
]);

const pathEvent = 'smart-inventory:navigate';

function subscribePath(onChange: () => void) {
  window.addEventListener('popstate', onChange);
  window.addEventListener(pathEvent, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(pathEvent, onChange);
  };
}

function getPath() {
  return window.location.pathname.replace(/\/+$/, '') || '/';
}

function navigate(path: string) {
  if (getPath() !== path) {
    window.history.pushState(null, '', path);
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
        if (!controller.signal.aborted) {
          setHealth('unavailable');
        }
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

interface InventoryRow {
  sku: string;
  product: string;
  quantity: number;
  expiry: string;
}

const columns = [
  { key: 'product', label: 'Product', render: (row: InventoryRow) => row.product },
  { key: 'sku', label: 'SKU', render: (row: InventoryRow) => row.sku },
  { key: 'quantity', label: 'On hand', render: (row: InventoryRow) => row.quantity, numeric: true },
  { key: 'expiry', label: 'Next expiry', render: (row: InventoryRow) => row.expiry, numeric: true },
];

function InventoryPreview() {
  const queryId = useId();
  const [filterOpen, setFilterOpen] = useState(false);
  const [query, setQuery] = useState('');
  const errorId = `${queryId}-error`;

  function applyFilter(data: FormData) {
    const search = String(data.get('query') ?? '').trim();
    if (search.length < 2) {
      return { fields: { query: 'Enter at least two characters.' } };
    }
    setQuery(search);
    return undefined;
  }

  return (
    <section className="inventory-preview" aria-labelledby="inventory-preview-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Stock visibility</p>
          <h2 id="inventory-preview-title">Inventory at a glance</h2>
          <p className="muted">Review stock levels and upcoming expiry dates.</p>
        </div>
        <button className="button button--secondary" type="button"
          onClick={() => setFilterOpen(true)}>
          <Icon name="search" /> Filter inventory
        </button>
      </div>
      {query && <div className="active-filter">
        <span>Search: <strong>{query}</strong></span>
        <button className="button button--secondary" type="button" onClick={() => setQuery('')}>
          Clear filter
        </button>
      </div>}
      <DataTable label="Inventory preview" columns={columns} rows={[]} rowKey={(row) => row.sku}
        state={{
          status: 'empty',
          message: query ? `No results for “${query}”.` : 'No inventory has been connected yet.',
        }} />
      {filterOpen && (
        <Dialog title="Filter inventory" description="Search by product name or SKU."
          submitLabel="Apply filter" onClose={() => setFilterOpen(false)} onSubmit={applyFilter}>
          {(fields) => (
            <div className="form-field form-field--wide">
              <label htmlFor={queryId}>Product name or SKU</label>
              <input id={queryId} data-initial-focus name="query" type="text" required minLength={2}
                defaultValue={query} aria-invalid={Boolean(fields.query)}
                aria-describedby={fields.query ? errorId : undefined} />
              <FieldError id={errorId} message={fields.query} />
            </div>
          )}
        </Dialog>
      )}
    </section>
  );
}

export default function App() {
  const path = useSyncExternalStore(subscribePath, getPath);
  const group = navigation.find((entry) => entry.links.some((link) => link.path === path));
  const page = group?.links.find((link) => link.path === path);
  const pageLabel = page?.label ?? 'Page not found';
  const overview = path === '/';
  const description = previewDescriptions.get(path);

  return (
    <Workspace navigation={navigation} path={path} pageLabel={pageLabel} onNavigate={navigate}
      identity={<Badge>Local preview</Badge>}>
      <div className="workspace-page" key={path}>
        <div className={`page-intro${overview ? ' page-intro--hero' : ''}`}>
          <div>
            <p className="eyebrow">{overview ? 'Inventory workspace' : group?.label ?? 'Workspace'}</p>
            <h1 tabIndex={-1}>{overview ? 'Smart Inventory' : pageLabel}</h1>
            {overview && <p className="page-summary">Inventory and expiry management</p>}
            {overview && <p className="muted">Keep stock and shelf life in view, in one workspace.</p>}
          </div>
          {overview && <div className="hero-mark" aria-hidden="true"><Icon name="box" /></div>}
        </div>
        {(overview || path === '/products') && <InventoryPreview />}
        {(overview || path === '/system') && <ConnectionStatus />}
        {description && <div className="preview-panel"><p>{description}</p></div>}
        {!page && <p>This page does not exist. <a href="/">Return to overview</a>.</p>}
      </div>
    </Workspace>
  );
}
