import { useId, useState } from 'react';
import { ApiError, formErrors } from '../../api/client';
import type { ProductPickerItem } from '../../api/client';
import Dialog from '../../components/Dialog';
import Feedback, { Badge, FieldError, Notice } from '../../components/Feedback';
import { Field, formText, useResource } from '../WorkspaceControls';
import {
  lockCountId, movementsPath, movementTypes, suppliersPath, useStockPost, useStockScope, validAmount,
} from './api';
import type { MovementType, StockFormErrors, StockScope, SupplierOption, WasteScope } from './api';

const recordableTypes: MovementType[] = ['receipt', 'sale', 'damage', 'waste', 'other_removal'];
export const policyMessage = 'Sales are blocked until the owner verifies the store expiry policy.';

export function StockSelect({ name, label, options, value, onChange, error, initial }: {
  name: string;
  label: string;
  options: { value: string | number; label: string }[];
  value: string;
  onChange: (value: string) => void;
  error?: string;
  initial?: boolean;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} name={name} value={value} required data-initial-focus={initial ? '' : undefined}
        aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
        onChange={(event) => onChange(event.target.value)}>
        <option value="">Select {label.toLowerCase()}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      {error && <FieldError id={errorId} message={error} />}
    </div>
  );
}

export function productOptions(products: ProductPickerItem[]) {
  return products.map(({ id, sku, name, active }) => ({
    value: id, label: `${sku} — ${name}${active ? '' : ' (inactive)'}`,
  }));
}

export function batchOptions(scopes: StockScope[]) {
  return scopes.flatMap((scope) => scope.batch_id === null ? [] : [{
    value: scope.batch_id,
    label: `${scope.batch_code} · ${scope.expiry_date} · ${scope.on_hand} ${scope.unit} on hand`
      + `${scope.expired ? ' · Expired' : ''}${scope.count_locked ? ' · Count locked' : ''}`,
  }]);
}

export function ScopeBadges({ scope }: { scope: StockScope }) {
  return (
    <>
      {scope.expired && <Badge tone="danger">Expired</Badge>}
      {scope.count_locked && <Badge tone="warning">Count locked</Badge>}
    </>
  );
}

export function LockNotice({ countId }: { countId: number }) {
  return (
    <Notice urgent>
      Stock is locked by <a href="/counts" target="_blank" rel="noopener">
        count #{countId} (opens in a new tab)</a>.
      {' Ask the owner or designated backup to review it, then revalidate stock and retry.'}
    </Notice>
  );
}

function ReceiptFields({ tracked, fields }: {
  tracked: boolean;
  fields: Readonly<Record<string, string>>;
}) {
  const suppliers = useResource<SupplierOption[]>(suppliersPath, 'Supplier options');
  return (
    <>
      {tracked && <>
        <Field name="batch_code" label="Batch code" required error={fields.batch_code} maxLength={160} />
        <Field name="expiry_date" label="Printed expiry (YYYY-MM-DD)" required
          error={fields.expiry_date} maxLength={10} />
      </>}
      <Field name="supplier_id" label="Supplier" kind="select" required error={fields.supplier_id}
        options={[{ value: '', label: 'Select supplier' }, ...(suppliers.data ?? []).map(({ id, name }) => (
          { value: id, label: name }
        ))]} />
      {suppliers.state && <Feedback state={suppliers.state} />}
      {suppliers.data?.length === 0 && <Notice>Ask the owner to add a supplier before receiving stock.</Notice>}
      <Field name="unit_cost" label="Unit cost" kind="decimal" required error={fields.unit_cost} />
    </>
  );
}

export default function MovementDialog({ products, initialScope, onClose, onPosted }: {
  products: ProductPickerItem[];
  initialScope?: WasteScope;
  onClose: () => void;
  onPosted: () => void;
}) {
  const [type, setType] = useState<MovementType | ''>(initialScope ? 'waste' : '');
  const [productId, setProductId] = useState(initialScope?.productId ?? '');
  const [batchId, setBatchId] = useState(initialScope?.batchId ?? '');
  const [conflictCount, setConflictCount] = useState<number | null>(null);
  const product = products.find(({ id }) => String(id) === productId);
  const tracked = product?.expiry_tracked === true;
  const receipt = type === 'receipt';
  const sale = type === 'sale';
  const { read, reload } = useStockScope(product ? productId : '', sale && tracked);
  const stock = read && 'data' in read ? read.data : undefined;
  const scopes = stock ? ('scopes' in stock ? stock.scopes : stock.candidates) : [];
  const suggestion = stock && 'suggestion' in stock ? stock.suggestion : null;
  const selected = scopes.find((scope) => tracked
    ? String(scope.batch_id) === batchId : scope.batch_id === null);
  const linkedBatch = Boolean(initialScope && batchId && batchId === initialScope.batchId);
  const invalidScope = linkedBatch && (!product || !tracked || (Boolean(stock) && !selected));
  const invalidScopeMessage = 'The linked stock scope is no longer available. Check the SKU and batch.';
  const countId = conflictCount ?? (receipt ? null : selected?.count_id);
  const post = useStockPost(movementsPath);

  function changeType(value: string) {
    const nextType = recordableTypes.find((item) => item === value) ?? '';
    setType(nextType);
    if ((nextType === 'receipt' || nextType === 'sale') && !product?.active) setProductId('');
    setBatchId('');
    setConflictCount(null);
    reload();
  }

  function changeBatch(value: string) {
    setBatchId(value);
    setConflictCount(null);
  }

  function revalidate() {
    setConflictCount(null);
    reload();
  }

  async function submit(data: FormData): Promise<StockFormErrors | undefined> {
    if (!type) return { fields: { type: 'Select a movement type.' } };
    if (!product) return { fields: { product_id: 'Select a product SKU.' } };
    if (!stock) return { message: 'Read current stock before posting this movement.' };
    if (invalidScope) return { message: invalidScopeMessage };
    if (sale && !stock.policy_verified) return { message: policyMessage };
    if (!receipt && tracked && !selected) return { fields: { batch_id: 'Select the actual batch.' } };
    if (countId != null) return { fields: {} };
    if (sale && selected?.expired) return { fields: { batch_id: 'Expired stock cannot be sold.' } };

    const quantity = formText(data, 'quantity').trim();
    if (!validAmount(quantity, true)) {
      return { fields: { quantity: 'Enter a positive quantity with up to three decimal places.' } };
    }
    if (!receipt && Number(quantity) > Number(selected?.on_hand ?? 0)) {
      return { fields: { quantity: 'Enter a quantity no greater than the stock on hand.' } };
    }

    const payload = { type, product_id: product.id, quantity };
    let command: object = { ...payload, batch_id: selected?.batch_id ?? null };
    if (receipt) {
      const batchCode = formText(data, 'batch_code').trim();
      const expiryDate = formText(data, 'expiry_date').trim();
      const supplierId = formText(data, 'supplier_id');
      const unitCost = formText(data, 'unit_cost').trim();
      if (tracked && !batchCode) return { fields: { batch_code: 'Enter the printed batch code.' } };
      if (tracked && !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
        return { fields: { expiry_date: 'Enter the printed expiry in YYYY-MM-DD format.' } };
      }
      if (!supplierId) return { fields: { supplier_id: 'Select a supplier.' } };
      if (!validAmount(unitCost)) {
        return { fields: { unit_cost: 'Enter a nonnegative cost with up to three decimal places.' } };
      }
      command = {
        ...payload, supplier_id: Number(supplierId), unit_cost: unitCost,
        ...(tracked ? { batch_code: batchCode, expiry_date: expiryDate } : {}),
      };
    }

    try {
      await post(command);
    } catch (error) {
      const locked = lockCountId(error);
      if (locked !== null) {
        setConflictCount(locked);
        return { fields: {} };
      }
      const result = formErrors(error);
      if (error instanceof ApiError) {
        const { code } = error.body;
        if (code === 'POLICY_UNVERIFIED') {
          reload();
          return { message: policyMessage };
        }
        const field = {
          INSUFFICIENT_STOCK: 'quantity', BALANCE_LIMIT: 'quantity', EXPIRED_BATCH: 'batch_id',
          INACTIVE_PRODUCT: 'product_id',
        }[code];
        if (field) {
          reload();
          return { ...result, fields: { ...result.fields, [field]: result.message } };
        }
        if (receipt && code === 'invalid_input' && !Object.keys(result.fields ?? {}).length) {
          const receiptField = {
            'Batch code cannot be blank.': 'batch_code',
            'Batch expiry cannot change.': 'expiry_date',
            'Batch code or expiry mismatch.': 'expiry_date',
            'Supplier does not exist.': 'supplier_id',
          }[result.message];
          if (receiptField) return { ...result, fields: { [receiptField]: result.message } };
        }
      }
      return result;
    }
    onPosted();
    return undefined;
  }

  const scopeError = countId != null ? 'This scope is locked.' : undefined;
  return (
    <Dialog title="Record movement" submitLabel="Post movement" pendingLabel="Posting movement…"
      onClose={onClose} onSubmit={submit}>
      {(fields) => <>
        <StockSelect name="type" label="Movement type" initial value={type} onChange={changeType}
          error={fields.type} options={recordableTypes.map((value) => ({ value, label: movementTypes[value] }))} />
        <StockSelect name="product_id" label="SKU" value={productId}
          error={fields.product_id ?? (!tracked ? scopeError : undefined)}
          options={productOptions(products.filter((item) => !(receipt || sale) || item.active))}
          onChange={(value) => {
            setProductId(value);
            changeBatch('');
            reload();
          }} />
        {invalidScope && <Notice urgent>{invalidScopeMessage}</Notice>}
        {product && !read && <Notice>Checking current stock…</Notice>}
        {read && 'error' in read && <Notice urgent>{read.error}</Notice>}
        {sale && stock?.policy_verified === false && <Notice urgent>{policyMessage}</Notice>}
        {sale && tracked && stock && (suggestion ? (
          <div className="form-field">
            <p>Suggested batch: {suggestion.batch_code} · Expires {suggestion.expiry_date}
              {' · '}{suggestion.available} {suggestion.unit} available</p>
            <button type="button" className="button button--secondary"
              onClick={() => changeBatch(String(suggestion.batch_id))}>Use batch</button>
          </div>
        ) : <Notice>No eligible batch suggestion. Check availability and blocking reasons.</Notice>)}
        {type && !receipt && tracked && <StockSelect name="batch_id" label="Batch" value={batchId}
          onChange={changeBatch} error={fields.batch_id ?? scopeError} options={batchOptions(scopes)} />}
        {type && !receipt && product && stock && !tracked && !selected && <Notice>No stock on hand.</Notice>}
        {type && !receipt && selected && <div className="form-field">
          <p>{selected.on_hand} {selected.unit} on hand · {selected.available} available
            {selected.expiry_date && ` · Expires ${selected.expiry_date}`}</p>
          <ScopeBadges scope={selected} />
          {sale && selected.expired && <Notice urgent>Expired stock cannot be sold. Record waste instead.</Notice>}
        </div>}
        {countId != null && <LockNotice countId={countId} />}
        {product && <button type="button" className="button button--secondary" disabled={!read}
          onClick={revalidate}>Revalidate stock</button>}
        {receipt && product && <ReceiptFields key={product.id} tracked={tracked} fields={
          scopeError && tracked ? { ...fields, batch_code: scopeError } : fields
        } />}
        <Field name="quantity" label="Quantity" kind="decimal" required error={fields.quantity} />
      </>}
    </Dialog>
  );
}
