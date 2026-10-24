import { useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { ApiError } from '../api/errors';
import { useAuth } from '../auth/AuthProvider';
import { Button, ErrorNotice, Loading, TextInput } from '../components/ui';
import { APP_NAME } from '../config';

/** Only ever send someone on to a page of this app, never to another site. */
function safeNext(value: string | null): string {
  return value && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

export function SignInPage() {
  const { state, signIn } = useAuth();
  const [params] = useSearchParams();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  if (state.status === 'loading') return <Loading label="Checking your session…" />;
  if (state.status === 'signed-in') return <Navigate to={safeNext(params.get('next'))} replace />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(identifier.trim(), password);
    } catch (caught) {
      setError(caught);
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  const fieldError = error instanceof ApiError ? error : null;

  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-brand-700 text-white">
            <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden="true">
              <path
                d="M4 12l12-6 12 6-12 6z M9 15v6c0 2 3.5 4 7 4s7-2 7-4v-6"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <h1 className="text-xl font-semibold text-slate-900">{APP_NAME}</h1>
          <p className="mt-1 text-sm text-slate-600">Sign in to continue</p>
        </div>

        <form
          onSubmit={submit}
          className="space-y-4 rounded-lg bg-white p-6 shadow-sm ring-1 ring-slate-200"
          noValidate
        >
          <TextInput
            label="Phone number, email or username"
            name="identifier"
            autoComplete="username"
            inputMode="email"
            required
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            hint="For example 024 123 4567"
            error={fieldError?.fieldError('identifier')}
          />
          <TextInput
            label="Password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={fieldError?.fieldError('password')}
          />

          {error !== null && <ErrorNotice error={error} shownFields={['identifier', 'password']} />}

          <Button type="submit" className="w-full" busy={busy} disabled={!identifier || !password}>
            Sign in
          </Button>
        </form>

        <p className="mt-6 text-center text-xs text-slate-500">
          Forgotten your password? Ask the school office to reset it.
        </p>
      </div>
    </div>
  );
}
