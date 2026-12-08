import { useEffect, useRef, useState } from 'react';
import { ApiError, apiJson, formErrors } from '../../api/client';
import { useSession } from '../access/SessionProvider';

export const movementsPath = '/api/v1/movements';
export const countsPath = '/api/v1/counts';
export const availabilityPath = '/api/v1/stock-availability';
export const suggestionsPath = '/api/v1/sale-batch-suggestions';
export const productsPath = '/api/v1/products';
export const suppliersPath = '/api/v1/suppliers/options';

export const movementTypes = {
  receipt: 'Receipt', sale: 'Sale', damage: 'Damage', waste: 'Waste',
  other_removal: 'Other removal', opening: 'Opening stock', count_variance: 'Count variance',
};
export type MovementType = Exclude<keyof typeof movementTypes, 'opening' | 'count_variance'>;

export interface StockFormErrors {
  message?: string;
  fields?: Readonly<Record<string, string>>;
}

export interface Scope {
  product_id: number;
  sku: string;
  product_name: string;
  batch_id: number | null;
  batch_code: string | null;
  expiry_date: string | null;
}

export interface Movement extends Scope {
  id: string;
  type: keyof typeof movementTypes;
  quantity_delta: string;
  actor_name: string;
  posted_at: string;
  source_ref: string | null;
  count_id: number | null;
}

export interface StockScope extends Scope {
  unit: string;
  on_hand: string;
  available: string;
  expired_quantity: string;
  count_locked_quantity: string;
  expired: boolean;
  count_locked: boolean;
  count_id: number | null;
  sale_eligible: boolean;
}

export interface Availability {
  policy_verified: boolean;
  scopes: StockScope[];
}

export interface Suggestions {
  policy_verified: boolean;
  candidates: StockScope[];
  suggestion: StockScope | null;
}

export interface Count extends Scope {
  id: number;
  recorded_quantity: string;
  observed_quantity: string;
  variance: string;
  status: 'pending' | 'approved' | 'rejected';
  actor_name: string;
  submitted_at: string;
  decided_by_name: string | null;
  decided_at: string | null;
  movement_id: string | null;
}

export interface SupplierOption {
  id: number;
  name: string;
}

export interface WasteScope {
  productId: string;
  batchId: string;
}

export function readWasteScope(search: string): WasteScope | undefined {
  const params = new URLSearchParams(search);
  const productId = params.get('product_id') ?? '';
  const batchId = params.get('batch_id') ?? '';
  const isId = (value: string) => /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
  if (params.get('type') === 'waste' && isId(productId) && isId(batchId)) {
    return { productId, batchId };
  }
  return undefined;
}

export function signed(quantity: string) {
  return Number(quantity) > 0 ? `+${quantity}` : quantity;
}

export function validAmount(value: string, positive = false) {
  return /^(?:\d{1,12}(?:\.\d{1,3})?|\.\d{1,3})$/.test(value)
    && (!positive || Number(value) > 0);
}

type StockRead = { data: Availability | Suggestions } | { error: string };

export function useStockScope(productId: string, suggestions: boolean) {
  const { request } = useSession();
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{ path: string; version: number; read: StockRead }>();
  const endpoint = suggestions ? suggestionsPath : availabilityPath;
  const path = productId ? `${endpoint}?${new URLSearchParams({ product_id: productId })}` : '';

  useEffect(() => {
    if (!path) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    void request<Availability | Suggestions>(path, { signal }).then((data) => {
      if (!data) throw new Error('Missing response data.');
      if (!signal.aborted) setResult({ path, version, read: { data } });
    }).catch((error: unknown) => {
      if (!signal.aborted) setResult({ path, version, read: { error: formErrors(error).message } });
    });
    return () => controller.abort();
  }, [path, request, version]);

  return {
    read: result?.path === path && result.version === version ? result.read : undefined,
    reload: () => setVersion((previous) => previous + 1),
  };
}

export function lockCountId(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.body.code !== 'COUNT_LOCKED') return null;
  const { details } = error.body;
  return details && typeof details === 'object' && 'count_id' in details
    && typeof details.count_id === 'number' ? details.count_id : null;
}

export function useStockPost(path: string) {
  const { request } = useSession();
  const requestIds = useRef(new Map<string, string>());

  return (payload: object) => {
    const key = JSON.stringify(payload);
    let requestId = requestIds.current.get(key);
    if (!requestId) {
      requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => (
        byte.toString(16).padStart(2, '0')
      )).join('');
      requestIds.current.set(key, requestId);
    }
    return request(path, apiJson('POST', { ...payload, request_id: requestId }));
  };
}
