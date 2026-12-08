import { useState } from 'react';
import type { ProductPickerItem } from '../../api/client';
import DataTable from '../../components/DataTable';
import Dialog from '../../components/Dialog';
import Feedback, { Badge, Notice } from '../../components/Feedback';
import { useSession } from '../access/SessionProvider';
import {
  Field, FocusedSection, formText, saveRecord, useResource,
} from '../WorkspaceControls';

export interface Category {
  id: number;
  name: string;
}

export interface Product extends ProductPickerItem {
  description: string;
  min_stock: string;
  purchase_price: string;
  selling_price: string;
  preferred_supplier_id: number | null;
}

type References = {
  categories: Category[];
  suppliers: Category[];
};

type Panel = { target: HTMLElement } & ({ kind: 'categories' } | { kind: 'product'; row: Product });
type Editor = { kind: 'product'; row?: Product }
  | { kind: 'deactivate'; row: Product }
  | { kind: 'category'; row?: Category };

const productPath = '/api/v1/products';
const categoryPath = '/api/v1/categories';
const emptyFilters = { search: '', category: '', status: '' };
const moneyFields = [
  { name: 'min_stock', label: 'Minimum stock' },
  { name: 'purchase_price', label: 'Purchase price' },
  { name: 'selling_price', label: 'Selling price' },
] as const;

function ProductFields({ row, categories, suppliers, fields }: References & {
  row?: Product;
  fields: Readonly<Record<string, string>>;
}) {
  return (
    <>
      <Field name="name" label="Product name" initial required value={row?.name} error={fields.name} />
      <Field name="sku" label="SKU" required value={row?.sku} error={fields.sku} />
      <Field name="category_id" label="Category" kind="select" required value={row?.category_id ?? ''}
        options={[{ value: '', label: 'Choose a category' }, ...categories.map(({ id, name }) => (
          { value: id, label: name }
        ))]} error={fields.category_id} />
      <Field name="description" label="Description" kind="textarea" value={row?.description}
        maxLength={4000} error={fields.description} />
      <Field name="unit" label="Unit" required value={row?.unit} error={fields.unit} />
      <Field name="expiry_tracked" label="Expiry tracking" kind="select" required
        value={String(row?.expiry_tracked ?? false)}
        options={[{ value: 'false', label: 'Not tracked' }, { value: 'true', label: 'Tracked' }]}
        error={fields.expiry_tracked} />
      {moneyFields.map(({ name, label }) => (
        <Field key={name} name={name} label={label} kind="decimal" required
          value={row?.[name] ?? '0'} error={fields[name]} />
      ))}
      <Field name="preferred_supplier_id" label="Preferred supplier" kind="select"
        value={row?.preferred_supplier_id ?? ''} error={fields.preferred_supplier_id}
        options={[{ value: '', label: 'No preferred supplier' }, ...suppliers.map(({ id, name }) => (
          { value: id, label: name }
        ))]} />
    </>
  );
}

function productPayload(data: FormData) {
  const supplier = formText(data, 'preferred_supplier_id');
  return {
    name: formText(data, 'name').trim(),
    sku: formText(data, 'sku').trim(),
    category_id: Number(formText(data, 'category_id')),
    description: formText(data, 'description'),
    unit: formText(data, 'unit').trim(),
    expiry_tracked: formText(data, 'expiry_tracked') === 'true',
    min_stock: formText(data, 'min_stock').trim(),
    purchase_price: formText(data, 'purchase_price').trim(),
    selling_price: formText(data, 'selling_price').trim(),
    preferred_supplier_id: supplier ? Number(supplier) : null,
  };
}

function ProductDetails({ id, categories, suppliers }: {
  id: number;
  categories?: Category[];
  suppliers?: Category[];
}) {
  const { data, state } = useResource<Product>(`${productPath}/${id}`, 'Product details');
  if (state) return <Feedback state={state} />;
  if (!data) return null;
  const { category_id: categoryId, preferred_supplier_id: supplierId } = data;
  const supplier = suppliers?.find((item) => item.id === supplierId);
  return (
    <>
      <dl className="record-details">
        <div><dt>SKU</dt><dd>{data.sku}</dd></div>
        <div><dt>Description</dt><dd>{data.description || 'No description'}</dd></div>
        <div><dt>Category</dt><dd>{categories?.find(({ id }) => id === categoryId)?.name
          ?? 'Unavailable'}</dd></div>
        <div><dt>Unit</dt><dd>{data.unit}</dd></div>
        <div><dt>Expiry tracking</dt><dd>{data.expiry_tracked ? 'Tracked' : 'Not tracked'}</dd></div>
        <div><dt>Preferred supplier</dt><dd>{supplierId === null
          ? 'None linked' : supplier?.name ?? 'Supplier details unavailable'}</dd></div>
      </dl>
      <h3>Batch stock</h3>
      <Notice>Batch stock is unavailable until stock tracking is connected.</Notice>
    </>
  );
}

export default function Catalog() {
  const { request } = useSession();
  const [filters, setFilters] = useState(emptyFilters);
  const [panel, setPanel] = useState<Panel>();
  const [editor, setEditor] = useState<Editor>();
  const [notice, setNotice] = useState('');

  const query = new URLSearchParams();
  if (filters.search.trim()) query.set('q', filters.search.trim());
  if (filters.category) query.set('category_id', filters.category);
  if (filters.status) query.set('active', filters.status);

  const products = useResource<Product[]>(query.size ? `${productPath}?${query}` : productPath, 'Products');
  const categories = useResource<Category[]>(categoryPath, 'Categories');
  const suppliers = useResource<Category[]>('/api/v1/suppliers', 'Supplier options');
  const canEditProduct = Boolean(categories.data?.length && suppliers.data);

  const columns = [
    { key: 'name', label: 'Product', render: (row: Product) => <>{row.name}<br /><small>{row.sku}</small></> },
    { key: 'stock', label: 'On hand', render: () => 'Unavailable', numeric: true },
    { key: 'min', label: 'Minimum stock', render: (row: Product) => row.min_stock, numeric: true },
    { key: 'purchase', label: 'Purchase price', render: (row: Product) => row.purchase_price, numeric: true },
    { key: 'selling', label: 'Selling price', render: (row: Product) => row.selling_price, numeric: true },
    { key: 'status', label: 'Status', render: (row: Product) => (
      <Badge tone={row.active ? 'success' : 'neutral'}>{row.active ? 'Active' : 'Inactive'}</Badge>
    ) },
    { key: 'actions', label: 'Actions', render: (row: Product) => (
      <div className="record-actions">
        <button type="button" className="button button--secondary" aria-label={`View product ${row.name}`}
          onClick={(event) => setPanel({ kind: 'product', row, target: event.currentTarget })}>
          View product
        </button>
        <button type="button" className="button button--secondary" aria-label={`Edit product ${row.name}`}
          disabled={!canEditProduct} onClick={() => setEditor({ kind: 'product', row })}>Edit</button>
        {row.active && (
          <button type="button" className="button button--secondary" aria-label={`Deactivate ${row.name}`}
            onClick={() => setEditor({ kind: 'deactivate', row })}>Deactivate</button>
        )}
      </div>
    ) },
  ];

  function saved(message: string) {
    setNotice(message);
    setPanel((current) => current?.kind === 'product' ? undefined : current);
    products.reload();
  }

  return (
    <>
      <section aria-label="Catalog controls">
        <div className="section-heading">
          <h2>Products</h2>
          <div className="record-actions">
            <button type="button" className="button button--secondary"
              onClick={(event) => setPanel({ kind: 'categories', target: event.currentTarget })}>
              Manage categories
            </button>
            <button type="button" className="button button--primary" disabled={!canEditProduct}
              onClick={() => setEditor({ kind: 'product' })}>Add product</button>
          </div>
        </div>
        <div className="record-filters">
          <label className="form-field">Search by name or SKU
            <input type="search" value={filters.search} maxLength={160}
              onChange={(event) => setFilters({ ...filters, search: event.target.value })} />
          </label>
          <label className="form-field">Category
            <select value={filters.category} disabled={!categories.data}
              onChange={(event) => setFilters({ ...filters, category: event.target.value })}>
              <option value="">All categories</option>
              {categories.data?.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="form-field">Status
            <select value={filters.status}
              onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
              <option value="">All statuses</option><option value="true">Active</option>
              <option value="false">Inactive</option>
            </select>
          </label>
          <button type="button" className="button button--secondary"
            onClick={() => setFilters(emptyFilters)}>Clear filters</button>
        </div>
        {categories.state && panel?.kind !== 'categories' && <Feedback state={categories.state} />}
        {suppliers.state && <Feedback state={suppliers.state} />}
        {categories.data?.length === 0 && <Notice>Add a category before creating a product.</Notice>}
        <Notice>{notice}</Notice>
      </section>
      {panel?.kind === 'product' && (
        <FocusedSection key={panel.row.id} title={panel.row.name} returnTo={panel.target}
          onClose={() => setPanel(undefined)}>
          <ProductDetails id={panel.row.id} categories={categories.data} suppliers={suppliers.data} />
        </FocusedSection>
      )}
      {panel?.kind === 'categories' && (
        <FocusedSection title="Manage categories" returnTo={panel.target}
          onClose={() => setPanel(undefined)}>
          <button type="button" className="button button--primary"
            onClick={() => setEditor({ kind: 'category' })}>Add category</button>
          {categories.state && <Feedback state={categories.state} />}
          {categories.data?.length === 0 && <Notice>No categories yet.</Notice>}
          <ul className="record-list">
            {categories.data?.map((row) => (
              <li key={row.id}>{row.name} <button type="button" className="button button--secondary"
                aria-label={`Rename ${row.name}`}
                onClick={() => setEditor({ kind: 'category', row })}>Rename</button></li>
            ))}
          </ul>
        </FocusedSection>
      )}
      <DataTable label="Product catalog" columns={columns} rows={products.data ?? []}
        rowKey={(row) => row.id} state={products.state ?? (products.data?.length === 0 ? {
          status: 'empty', message: query.size ? 'No products match these filters.' : 'No products yet.',
        } : undefined)} />
      {editor?.kind === 'product' && categories.data && suppliers.data && (
        <Dialog title={editor.row ? 'Edit product' : 'Add product'} submitLabel="Save product"
          onClose={() => setEditor(undefined)} onSubmit={(data) => saveRecord(request,
            editor.row ? `${productPath}/${editor.row.id}` : productPath,
            editor.row ? 'PATCH' : 'POST', productPayload(data), () => {
              saved(editor.row ? 'Product updated.' : 'Product added.');
            })}>
          {(fields) => <ProductFields row={editor.row} fields={fields}
            categories={categories.data ?? []} suppliers={suppliers.data ?? []} />}
        </Dialog>
      )}
      {editor?.kind === 'deactivate' && (
        <Dialog title={`Deactivate ${editor.row.name}?`}
          description="The product becomes inactive. Existing inventory history is preserved."
          submitLabel="Deactivate product" onClose={() => setEditor(undefined)}
          onSubmit={() => saveRecord(request, `${productPath}/${editor.row.id}`, 'PATCH',
            { active: false }, () => saved('Product deactivated.'))}>
          {() => null}
        </Dialog>
      )}
      {editor?.kind === 'category' && (
        <Dialog title={editor.row ? 'Rename category' : 'Add category'} submitLabel="Save category"
          onClose={() => setEditor(undefined)} onSubmit={(data) => saveRecord(request,
            editor.row ? `${categoryPath}/${editor.row.id}` : categoryPath, editor.row ? 'PATCH' : 'POST',
            { name: formText(data, 'name').trim() }, () => {
              setNotice(editor.row ? 'Category renamed.' : 'Category added.');
              categories.reload();
            })}>
          {(fields) => <Field name="name" label="Category name" value={editor.row?.name}
            error={fields.name} initial required />}
        </Dialog>
      )}
    </>
  );
}
