import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { Notice } from './Feedback';

interface FormErrors {
  message?: string;
  fields?: Readonly<Record<string, string>>;
}

interface DialogProps {
  title: string;
  description?: string;
  submitLabel: string;
  pendingLabel?: string;
  onClose: () => void;
  onSubmit: (data: FormData) => FormErrors | void | Promise<FormErrors | void>;
  children: (fields: Readonly<Record<string, string>>) => ReactNode;
}

const focusable = 'a[href], button, input, select, textarea, [tabindex]';

export default function Dialog({
  title, description, submitLabel, pendingLabel = 'Submitting…', onClose, onSubmit, children,
}: DialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FormErrors>();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return undefined;
    }
    const trigger = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus();

    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) {
        trigger.focus();
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (errors?.fields) {
      dialogRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [errors]);

  function requestClose() {
    if (!submitting.current) {
      onClose();
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      requestClose();
      return;
    }
    if (event.key !== 'Tab' || event.defaultPrevented) {
      return;
    }

    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(focusable))
      .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled')
        && !element.closest('[hidden], [inert]') && (element.checkVisibility?.() ?? true));
    const boundary = event.shiftKey ? controls.at(0) : controls.at(-1);
    if (boundary === document.activeElement) {
      event.preventDefault();
      const next = event.shiftKey ? controls.at(-1) : controls.at(0);
      next?.focus();
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) {
      return;
    }

    const data = new FormData(event.currentTarget);
    submitting.current = true;
    setBusy(true);
    setErrors(undefined);
    try {
      const result = await onSubmit(data);
      if (result) {
        setErrors(result);
      } else {
        onClose();
      }
    } catch {
      setErrors({ message: 'Could not complete the request. Try again.' });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialogRef} className="dialog" aria-labelledby={titleId} onKeyDown={handleKeyDown}
      aria-describedby={description ? descriptionId : undefined} onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}>
      <div className="dialog-header">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-button" aria-label="Close dialog" title="Close dialog"
          onClick={requestClose} aria-disabled={busy}>
          <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none"
            stroke="currentColor" strokeWidth="1.5">
            <path d="m6 6 12 12M6 18 18 6" />
          </svg>
        </button>
      </div>
      {description && <p className="muted dialog-description" id={descriptionId}>{description}</p>}
      <form noValidate onSubmit={submit} aria-busy={busy}>
        <div className="form-grid">{children(errors?.fields ?? {})}</div>
        <div className="dialog-actions">
          <button type="button" className="button button--secondary" onClick={requestClose}
            aria-disabled={busy}>Cancel</button>
          <button type="submit" className="button button--primary" aria-disabled={busy}>
            {submitLabel}
          </button>
        </div>
      </form>
      <Notice urgent>{errors?.message}</Notice>
      <Notice>{busy ? pendingLabel : undefined}</Notice>
    </dialog>
  );
}
