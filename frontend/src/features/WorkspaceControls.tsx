import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError, apiJson, formErrors } from '../api/client';
import type apiRequest from '../api/client';
import { FieldError } from '../components/Feedback';
import type { ReadState } from '../components/Feedback';
import { useSession } from './access/SessionProvider';

type LoadResult<Result> =
  | { path: string; data: Result }
  | { path: string; error: unknown };

export function useResource<Result>(path: string, label: string) {
  const { request } = useSession();
  const [result, setResult] = useState<LoadResult<Result>>();
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request<Result>(path, { signal }).then((data) => {
      if (data === undefined) {
        throw new Error('Missing response data.');
      }
      if (!signal.aborted) {
        setResult({ path, data });
      }
    }).catch((error: unknown) => {
      if (!signal.aborted) {
        setResult({ path, error });
      }
    });
    return () => controller.abort();
  }, [path, request, version]);

  function reload() {
    setResult((previous) => previous && 'error' in previous ? undefined : previous);
    setVersion((previous) => previous + 1);
  }

  const current = result?.path === path ? result : undefined;
  let state: ReadState | undefined;
  if (!current) {
    state = { status: 'loading', message: `Loading ${label}…` };
  } else if ('error' in current) {
    const { error } = current;
    const unavailable = !(error instanceof ApiError) || [404, 501, 503].includes(error.status);
    state = {
      status: 'error', onRetry: reload,
      message: unavailable ? `${label} unavailable. Try again.` : `Could not load ${label}: ${error.message}`,
    };
  }
  return { data: current && 'data' in current ? current.data : undefined, state, reload };
}

export async function saveRecord(
  request: typeof apiRequest, path: string, method: string, payload: object, onSaved: () => void,
) {
  try {
    await request(path, apiJson(method, payload));
  } catch (error) {
    return formErrors(error);
  }
  onSaved();
  return undefined;
}

export function formText(data: FormData, name: string) {
  return String(data.get(name) ?? '');
}

interface FieldProps {
  name: string;
  label: string;
  error?: string;
  value?: string | number;
  required?: boolean;
  initial?: boolean;
  kind?: 'text' | 'password' | 'decimal' | 'textarea' | 'select';
  options?: readonly { value: string | number; label: string }[];
  autoComplete?: string;
  maxLength?: number;
}

export function Field({
  name, label, error, value, required, initial, kind = 'text', options, autoComplete, maxLength,
}: FieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const props = {
    id, name, required, defaultValue: value,
    'data-initial-focus': initial ? '' : undefined,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
  };

  let input = <input {...props} autoComplete={autoComplete} maxLength={maxLength}
    type={kind === 'password' ? 'password' : 'text'}
    inputMode={kind === 'decimal' ? 'decimal' : undefined} />;
  if (kind === 'textarea') {
    input = <textarea {...props} rows={3} maxLength={maxLength} />;
  } else if (kind === 'select') {
    input = (
      <select {...props}>
        {options?.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    );
  }
  return (
    <div className="form-field">
      <label htmlFor={id}>{label}</label>
      {input}
      {error && <FieldError id={errorId} message={error} />}
    </div>
  );
}

export function FocusedSection({ title, children, onClose, returnTo }: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  returnTo: HTMLElement;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
    return () => { if (returnTo.isConnected) returnTo.focus(); };
  }, [returnTo]);

  return (
    <section className="preview-panel" aria-labelledby={id}>
      <div className="section-heading">
        <h2 id={id} tabIndex={-1} ref={heading}>{title}</h2>
        <button type="button" className="button button--secondary" onClick={onClose}>Back to list</button>
      </div>
      {children}
    </section>
  );
}
