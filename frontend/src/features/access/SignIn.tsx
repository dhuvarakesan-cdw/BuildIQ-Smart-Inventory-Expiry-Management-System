import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, formErrors } from '../../api/client';
import { Notice } from '../../components/Feedback';
import { Field, formText } from '../WorkspaceControls';
import { useSession } from './SessionProvider';

export default function SignIn() {
  const { signIn } = useSession();
  const form = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<ReturnType<typeof formErrors>>();
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (errors?.fields) {
      form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [errors]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    setErrors(undefined);
    setPending(true);
    try {
      await signIn(formText(data, 'username').trim(), formText(data, 'password'));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setErrors({ message: 'The username or password is incorrect.' });
      } else {
        setErrors(formErrors(error));
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="preview-panel" aria-labelledby="sign-in-heading">
      <h2 id="sign-in-heading">Sign in to your workspace</h2>
      <p className="muted">Use the named account provided by your store owner.</p>
      <form ref={form} onSubmit={submit} aria-busy={pending}>
        <div className="form-grid">
          <Field name="username" label="Username" autoComplete="username"
            required error={errors?.fields?.username} />
          <Field name="password" label="Password" kind="password" autoComplete="current-password"
            required error={errors?.fields?.password} />
        </div>
        <button className="button button--primary" type="submit" aria-disabled={pending}>
          {pending ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <Notice urgent>{errors?.message}</Notice>
    </section>
  );
}
