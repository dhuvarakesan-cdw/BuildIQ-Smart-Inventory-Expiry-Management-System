import { useState } from 'react';
import DataTable from '../../components/DataTable';
import Dialog from '../../components/Dialog';
import Feedback, { Notice } from '../../components/Feedback';
import { useSession } from '../access/SessionProvider';
import {
  Field, FocusedSection, formText, saveRecord, useResource,
} from '../WorkspaceControls';
import type { Product } from '../catalog/Catalog';

interface Supplier {
  id: number;
  name: string;
  contact: string;
  address: string;
}

interface Purchase {
  sku: string;
  batch: string | null;
  quantity: string;
  unit_cost: string;
  posted_at: string;
  reference: string | null;
}

const supplierPath = '/api/v1/suppliers';
const purchaseColumns = [
  { key: 'sku', label: 'SKU', render: (row: Purchase) => row.sku },
  { key: 'batch', label: 'Batch', render: (row: Purchase) => row.batch ?? 'Not applicable' },
  { key: 'quantity', label: 'Quantity', numeric: true, render: (row: Purchase) => row.quantity },
  { key: 'cost', label: 'Unit cost', numeric: true, render: (row: Purchase) => row.unit_cost },
  { key: 'posted', label: 'Posted at', render: (row: Purchase) => (
    <time dateTime={row.posted_at}>{new Date(row.posted_at).toLocaleString()}</time>
  ) },
  { key: 'reference', label: 'Reference', render: (row: Purchase) => row.reference ?? 'None' },
];

function PurchaseReview({ supplier }: { supplier: Supplier }) {
  const purchases = useResource<Purchase[]>(`${supplierPath}/${supplier.id}/purchases`, 'Purchase history');
  const products = useResource<Product[]>('/api/v1/products', 'Linked products');
  const linked = products.data?.filter((row) => row.preferred_supplier_id === supplier.id);
  const occurrences = new Map<string, number>();
  const rows = purchases.data?.map((row) => {
    const identity = JSON.stringify([
      row.sku, row.batch, row.reference, row.posted_at, row.quantity, row.unit_cost,
    ]);
    const occurrence = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, occurrence);
    return { ...row, key: `${identity}:${occurrence}` };
  }) ?? [];

  return (
    <div className="workspace-page">
      <div>
        <h3>Linked products</h3>
        {products.state && <Feedback state={products.state} />}
        {linked?.length === 0 && <Notice>No linked products.</Notice>}
        {linked && linked.length > 0 && (
          <ul className="record-list">
            {linked.map(({ id, name, sku }) => <li key={id}>{name} ({sku})</li>)}
          </ul>
        )}
      </div>
      <div>
        <h3>Posted receipt history</h3>
        <p className="muted">Only posted receipts are shown.</p>
        <DataTable label="Posted receipts" columns={purchaseColumns} rows={rows}
          rowKey={(row) => row.key} state={purchases.state ?? (purchases.data?.length === 0 ? {
            status: 'empty', message: 'No posted receipts for this supplier.',
          } : undefined)} />
      </div>
    </div>
  );
}

export default function Suppliers() {
  const { request } = useSession();
  const suppliers = useResource<Supplier[]>(supplierPath, 'Suppliers');
  const [editor, setEditor] = useState<{ row?: Supplier }>();
  const [review, setReview] = useState<{ row: Supplier; target: HTMLElement }>();
  const [notice, setNotice] = useState('');
  const columns = [
    { key: 'name', label: 'Supplier', render: (row: Supplier) => row.name },
    { key: 'contact', label: 'Contact', render: (row: Supplier) => row.contact || 'Not provided' },
    { key: 'address', label: 'Address', render: (row: Supplier) => row.address || 'Not provided' },
    { key: 'actions', label: 'Actions', render: (row: Supplier) => (
      <div className="record-actions">
        <button type="button" className="button button--secondary"
          aria-label={`View purchases for ${row.name}`}
          onClick={(event) => setReview({ row, target: event.currentTarget })}>View purchases</button>
        <button type="button" className="button button--secondary" aria-label={`Edit supplier ${row.name}`}
          onClick={() => setEditor({ row })}>Edit</button>
      </div>
    ) },
  ];

  return (
    <>
      <section aria-label="Supplier directory">
        <div className="section-heading">
          <h2>Supplier directory</h2>
          <button type="button" className="button button--primary"
            onClick={() => setEditor({})}>Add supplier</button>
        </div>
        <Notice>{notice}</Notice>
        {review && (
          <FocusedSection key={review.row.id} title={`Purchases for ${
            suppliers.data?.find(({ id }) => id === review.row.id)?.name ?? review.row.name
          }`}
            returnTo={review.target} onClose={() => setReview(undefined)}>
            <PurchaseReview supplier={review.row} />
          </FocusedSection>
        )}
        <DataTable label="Suppliers" columns={columns} rows={suppliers.data ?? []}
          rowKey={(row) => row.id} state={suppliers.state ?? (suppliers.data?.length === 0 ? {
            status: 'empty', message: 'No suppliers yet.',
          } : undefined)} />
      </section>
      {editor && (
        <Dialog title={editor.row ? 'Edit supplier' : 'Add supplier'} submitLabel="Save supplier"
          onClose={() => setEditor(undefined)} onSubmit={(data) => saveRecord(request,
            editor.row ? `${supplierPath}/${editor.row.id}` : supplierPath, editor.row ? 'PATCH' : 'POST', {
              name: formText(data, 'name').trim(),
              contact: formText(data, 'contact').trim(),
              address: formText(data, 'address').trim(),
            }, () => {
              setNotice(editor.row ? 'Supplier updated.' : 'Supplier added.');
              suppliers.reload();
            })}>
          {(fields) => (
            <>
              <Field name="name" label="Supplier name" value={editor.row?.name} initial required
                error={fields.name} />
              <Field name="contact" label="Contact" value={editor.row?.contact} maxLength={500}
                error={fields.contact} />
              <Field name="address" label="Address" kind="textarea" value={editor.row?.address}
                maxLength={1000} error={fields.address} />
            </>
          )}
        </Dialog>
      )}
    </>
  );
}
