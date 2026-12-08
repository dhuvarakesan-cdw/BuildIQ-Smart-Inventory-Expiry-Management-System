import { useState } from 'react';
import type { ProductPickerItem } from '../../api/client';
import DataTable from '../../components/DataTable';
import Feedback, { Badge, Notice } from '../../components/Feedback';
import { useResource } from '../WorkspaceControls';
import MovementDialog, { policyMessage, ScopeBadges } from './MovementDialog';
import { availabilityPath, movementsPath, movementTypes, productsPath, signed } from './api';
import type { Availability, Movement, StockScope, WasteScope } from './api';

const historyColumns = [
  { key: 'product', label: 'Product', render: (row: Movement) => `${row.sku} — ${row.product_name}` },
  { key: 'batch', label: 'Batch', render: (row: Movement) => row.batch_code ?? 'Undated' },
  { key: 'type', label: 'Movement', render: (row: Movement) => <Badge>{movementTypes[row.type]}</Badge> },
  { key: 'quantity', label: 'Quantity', numeric: true, render: (row: Movement) => signed(row.quantity_delta) },
  { key: 'actor', label: 'Posted by', render: (row: Movement) => row.actor_name },
  { key: 'time', label: 'Posted', render: (row: Movement) => (
    <time dateTime={row.posted_at}>{new Date(row.posted_at).toLocaleString()}</time>
  ) },
  { key: 'reference', label: 'Reference', render: (row: Movement) => (
    row.source_ref ?? (row.count_id === null ? row.id : `Count #${row.count_id}`)
  ) },
];

const availabilityColumns = [
  { key: 'product', label: 'Product', render: (row: StockScope) => `${row.sku} — ${row.product_name}` },
  { key: 'batch', label: 'Batch', render: (row: StockScope) => <>
    {row.batch_code ?? 'Undated'}{row.expiry_date && ` · ${row.expiry_date}`} <ScopeBadges scope={row} />
  </> },
  { key: 'unit', label: 'Unit', render: (row: StockScope) => row.unit },
  { key: 'on-hand', label: 'On hand', numeric: true, render: (row: StockScope) => row.on_hand },
  { key: 'available', label: 'Available', numeric: true, render: (row: StockScope) => row.available },
  { key: 'expired', label: 'Expired', numeric: true, render: (row: StockScope) => row.expired_quantity },
  { key: 'locked', label: 'Count locked', numeric: true, render: (row: StockScope) => row.count_locked_quantity },
];

export default function Movements({ wasteScope }: { wasteScope?: WasteScope }) {
  const history = useResource<Movement[]>(movementsPath, 'Movement history');
  const availability = useResource<Availability>(availabilityPath, 'Stock availability');
  const products = useResource<ProductPickerItem[]>(productsPath, 'SKU options');
  const [editor, setEditor] = useState<{ initialScope?: WasteScope } | null>(
    wasteScope ? { initialScope: wasteScope } : null,
  );
  const [saved, setSaved] = useState(false);

  return (
    <>
      <section aria-label="Movement history">
        <div className="section-heading">
          <div><h2>Movement history</h2><p className="muted">Review the posted stock ledger.</p></div>
          <button type="button" className="button button--primary" disabled={!products.data?.length}
            onClick={() => { setSaved(false); setEditor({}); }}>Record movement</button>
        </div>
        {products.state && <Feedback state={products.state} />}
        {products.data?.length === 0 && <Notice>No products available for stock movements.</Notice>}
        {saved && <Notice>Movement posted.</Notice>}
        <DataTable label="Movement history" columns={historyColumns} rows={history.data ?? []}
          rowKey={(row) => row.id} state={history.state ?? (history.data?.length === 0 ? {
            status: 'empty', message: 'No movements have been posted.',
          } : undefined)} />
      </section>
      <section aria-label="Stock availability">
        <div className="section-heading">
          <div><h2>Stock availability</h2><p className="muted">Expired and locked quantities can overlap.</p></div>
          <button type="button" className="button button--secondary" onClick={availability.reload}>
            Refresh availability
          </button>
        </div>
        {availability.data?.policy_verified === false && <Notice urgent>{policyMessage}</Notice>}
        <DataTable label="Stock availability" columns={availabilityColumns}
          rows={availability.data?.scopes ?? []} rowKey={(row) => `${row.product_id}:${row.batch_id}`}
          state={availability.state} />
      </section>
      {editor && products.data && <MovementDialog products={products.data} initialScope={editor.initialScope}
        onClose={() => setEditor(null)} onPosted={() => {
          history.reload();
          availability.reload();
          setSaved(true);
        }} />}
    </>
  );
}
