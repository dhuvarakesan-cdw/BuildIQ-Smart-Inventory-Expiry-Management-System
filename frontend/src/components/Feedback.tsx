import type { ReactNode } from 'react';

type Tone = 'neutral' | 'success' | 'warning' | 'danger';

export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`badge badge--${tone}`}>{children}</span>;
}

export function FieldError({ id, message }: { id: string; message?: string }) {
  return <div className="field-error" id={id} role="alert">{message}</div>;
}

export function Notice({ children, urgent = false }: { children?: ReactNode; urgent?: boolean }) {
  return <div className="notice" role={urgent ? 'alert' : 'status'}>{children}</div>;
}

export type ReadState =
  | { status: 'loading'; message?: string }
  | { status: 'empty'; message?: string }
  | { status: 'error'; message: string; onRetry: () => void };

export default function Feedback({ state }: { state: ReadState }) {
  if (state.status === 'error') {
    return (
      <div className="read-feedback">
        <Notice urgent>{state.message}</Notice>
        <button type="button" className="button button--secondary" onClick={state.onRetry}>
          Retry
        </button>
      </div>
    );
  }

  const loading = state.status === 'loading';
  return (
    <div className="read-feedback">
      {loading && <span className="loading-mark" aria-hidden="true" />}
      <Notice>{state.message ?? (loading ? 'Loading…' : 'No results.')}</Notice>
    </div>
  );
}
