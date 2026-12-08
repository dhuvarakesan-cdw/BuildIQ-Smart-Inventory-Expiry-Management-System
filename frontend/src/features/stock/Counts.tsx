import { useState } from 'react';
import { ApiError, formErrors } from '../../api/client';
import type { ProductPickerItem } from '../../api/client';
import DataTable from '../../components/DataTable';
import Dialog from '../../components/Dialog';
import Feedback, { Badge, Notice } from '../../components/Feedback';
import { Field, formText, useResource } from '../WorkspaceControls';
import { useSession } from '../access/SessionProvider';
import { batchOptions, LockNotice, productOptions, StockSelect } from './MovementDialog';
import { countsPath, lockCountId, productsPath, signed, useStockPost, useStockScope, validAmount } from './api';
import type { Count, Scope, StockFormErrors } from './api';

function scopeName(row: Scope) {
  return `${row.sku} — ${row.product_name} · ${row.batch_code ?? 'Undated'}`;
}

function CountTime({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString()}</time>;
}

const historyColumns = [
  { key: 'id', label: 'Count', render: (row: Count) => `#${row.id}` },
  { key: 'scope', label: 'Scope', render: (row: Count) => <>
    {scopeName(row)}{row.expiry_date && ` · ${row.expiry_date}`}
  </> },
  { key: 'recorded', label: 'Recorded', numeric: true, render: (row: Count) => row.recorded_quantity },
  { key: 'counted', label: 'Counted', numeric: true, render: (row: Count) => row.observed_quantity },
  { key: 'variance', label: 'Variance', numeric: true, render: (row: Count) => signed(row.variance) },
  { key: 'status', label: 'Status', render: (row: Count) => {
    if (row.status === 'pending') return <Badge tone="warning">Pending · Count locked</Badge>;
    if (row.status === 'approved') return <Badge tone="success">Approved</Badge>;
    return <Badge>Rejected</Badge>;
  } },
  { key: 'actor', label: 'Submitted by', render: (row: Count) => row.actor_name },
  { key: 'submitted', label: 'Submitted', render: (row: Count) => <CountTime value={row.submitted_at} /> },
  { key: 'reviewer', label: 'Decided by', render: (row: Count) => row.decided_by_name ?? '—' },
  { key: 'decided', label: 'Decided', render: (row: Count) => (
    row.decided_at ? <CountTime value={row.decided_at} /> : '—'
  ) },
  { key: 'adjustment', label: 'Adjustment ref', render: (row: Count) => row.movement_id ?? '—' },
];

function CountDialog({ products, onClose, onSaved }: {
  products: ProductPickerItem[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [productId, setProductId] = useState('');
  const [batchId, setBatchId] = useState('');
  const [conflictCount, setConflictCount] = useState<number | null>(null);
  const product = products.find(({ id }) => String(id) === productId);
  const { read, reload } = useStockScope(productId, false);
  const stock = read && 'data' in read && 'scopes' in read.data ? read.data : undefined;
  const scopes = stock?.scopes ?? [];
  const tracked = product?.expiry_tracked === true;
  const scope = scopes.find((item) => tracked ? String(item.batch_id) === batchId : item.batch_id === null);
  const countId = conflictCount ?? scope?.count_id;
  const post = useStockPost(countsPath);

  async function submit(data: FormData): Promise<StockFormErrors | undefined> {
    if (!product) return { fields: { product_id: 'Select a product SKU.' } };
    if (!stock) return { message: 'Read current stock before submitting the count.' };
    if (tracked && !scope) return { fields: { batch_id: 'Select an existing batch.' } };
    if (countId != null) return {};
    const quantity = formText(data, 'observed_quantity').trim();
    if (!validAmount(quantity)) {
      return { fields: { observed_quantity: 'Enter a nonnegative quantity with up to three decimal places.' } };
    }
    try {
      await post({ product_id: product.id, batch_id: scope?.batch_id ?? null, observed_quantity: quantity });
    } catch (error) {
      const locked = lockCountId(error);
      if (locked !== null) {
        setConflictCount(locked);
        return {};
      }
      return formErrors(error);
    }
    onSaved('Count submitted. Stock is unchanged and the scope is locked pending review.');
    return undefined;
  }

  function changeBatch(value: string) {
    setBatchId(value);
    setConflictCount(null);
  }

  return (
    <Dialog title="Submit physical count" submitLabel="Submit count" pendingLabel="Submitting count…"
      description="Submitting does not change stock. It locks this SKU or batch until a reviewer decides the count."
      onClose={onClose} onSubmit={submit}>
      {(fields) => <>
        <StockSelect name="product_id" label="SKU" initial value={productId} error={fields.product_id}
          options={productOptions(products)} onChange={(value) => { setProductId(value); changeBatch(''); }} />
        {tracked && <StockSelect name="batch_id" label="Batch" value={batchId} onChange={changeBatch}
          error={fields.batch_id} options={batchOptions(scopes)} />}
        {product && !read && <Notice>Checking current stock…</Notice>}
        {read && 'error' in read && <Notice urgent>{read.error}</Notice>}
        {stock && tracked && scopes.length === 0 && <Notice>No existing batches for this SKU.</Notice>}
        {countId != null && <LockNotice countId={countId} />}
        {product && <button type="button" className="button button--secondary" disabled={!read}
          onClick={() => { setConflictCount(null); reload(); }}>Revalidate stock</button>}
        <Field name="observed_quantity" label="Observed quantity" kind="decimal" required
          error={fields.observed_quantity} />
      </>}
    </Dialog>
  );
}

function ReviewDialog({ count, onClose, onSaved, onStale }: {
  count: Count;
  onClose: () => void;
  onSaved: (message: string) => void;
  onStale: () => void;
}) {
  const post = useStockPost(`${countsPath}/${count.id}/decision`);

  async function submit(data: FormData) {
    const choice = formText(data, 'decision');
    if (choice !== 'approve' && choice !== 'reject') {
      return { fields: { decision: 'Choose whether to approve or reject this count.' } };
    }
    try {
      await post({ decision: choice });
    } catch (error) {
      if (error instanceof ApiError && error.body.code === 'COUNT_RESOLVED') onStale();
      return formErrors(error);
    }
    onSaved(choice === 'approve'
      ? 'Count approved. Any nonzero variance was posted and the scope was unlocked.'
      : 'Count rejected without adjustment. The scope was unlocked.');
    return undefined;
  }

  return (
    <Dialog title={`Review count #${count.id}`} submitLabel="Confirm decision" pendingLabel="Saving decision…"
      description="Either decision unlocks this scope. Only approval posts a nonzero variance to stock."
      onClose={onClose} onSubmit={submit}>
      {(fields) => <>
        <div className="form-field">
          <p>{scopeName(count)}{count.expiry_date && ` · Expires ${count.expiry_date}`}</p>
          <p>Recorded: {count.recorded_quantity} · Counted: {count.observed_quantity}</p>
          <p>Variance: {signed(count.variance)}</p>
        </div>
        <Field name="decision" label="Decision" kind="select" required initial error={fields.decision}
          options={[
            { value: '', label: 'Choose a decision' },
            { value: 'approve', label: 'Approve and post variance' },
            { value: 'reject', label: 'Reject without adjustment' },
          ]} />
      </>}
    </Dialog>
  );
}

export default function Counts() {
  const { state } = useSession();
  const canReview = state.status === 'signed-in' && state.session.capabilities.includes('approve_counts');
  const history = useResource<Count[]>(countsPath, 'Count history');
  const products = useResource<ProductPickerItem[]>(productsPath, 'SKU options');
  const [submitting, setSubmitting] = useState(false);
  const [review, setReview] = useState<Count>();
  const [notice, setNotice] = useState('');

  function saved(message: string) {
    history.reload();
    setNotice(message);
  }

  const columns = canReview ? [...historyColumns, {
    key: 'review', label: 'Review', render: (row: Count) => row.status === 'pending' && (
      <button type="button" className="button button--secondary"
        onClick={() => { setNotice(''); setReview(row); }} aria-label={`Review count #${row.id}`}>
        Review count
      </button>
    ),
  }] : historyColumns;

  return (
    <section aria-label="Count history">
      <div className="section-heading">
        <div><h2>Count history</h2><p className="muted">Observe stock and reconcile variances.</p></div>
        <button type="button" className="button button--primary" disabled={!products.data?.length}
          onClick={() => { setNotice(''); setSubmitting(true); }}>Submit physical count</button>
      </div>
      {products.state && <Feedback state={products.state} />}
      {products.data?.length === 0 && <Notice>No products available to count.</Notice>}
      <Notice>{notice}</Notice>
      <DataTable label="Count history" columns={columns} rows={history.data ?? []}
        rowKey={(row) => row.id} state={history.state ?? (history.data?.length === 0 ? {
          status: 'empty', message: 'No physical counts have been submitted.',
        } : undefined)} />
      {submitting && products.data && <CountDialog products={products.data}
        onClose={() => setSubmitting(false)} onSaved={saved} />}
      {canReview && review && <ReviewDialog count={review} onClose={() => setReview(undefined)}
        onSaved={saved} onStale={history.reload} />}
    </section>
  );
}
