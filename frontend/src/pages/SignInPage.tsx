import { useState, type FormEvent } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { ApiError } from '../api/errors';
import { type MfaChallenge, type MfaMethod, useAuth } from '../auth/AuthProvider';
import { Button, Checkbox, ErrorNotice, Loading, TextInput } from '../components/ui';
import { APP_NAME } from '../config';
import { PORTAL_NAME, portal, portalUrl, type Portal } from '../portal';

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
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);

  if (state.status === 'loading') return <Loading label="Checking your session…" />;
  if (state.status === 'signed-in') return <Navigate to={safeNext(params.get('next'))} replace />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setChallenge(await signIn(identifier.trim(), password));
    } catch (caught) {
      setError(caught);
    } finally {
      // Cleared either way: after a challenge it is no longer needed, and a
      // password left in the page is one less thing to leave behind.
      setPassword('');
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
          {portal() === 'ADMIN' && (
            <p className="mt-2 inline-block rounded-full bg-brand-50 px-3 py-0.5 text-xs font-semibold text-brand-800">
              Admin dashboard
            </p>
          )}
          <p className="mt-1 text-sm text-slate-600">{challenge ? 'One more step' : 'Sign in to continue'}</p>
        </div>

        {challenge ? (
          <CodeStep
            challenge={challenge}
            onRestart={(reason) => {
              setChallenge(null);
              setError(reason);
            }}
          />
        ) : (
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
            {error instanceof ApiError && error.code === 'WRONG_PORTAL' && <ElsewhereLink />}

            <Button type="submit" className="w-full" busy={busy} disabled={!identifier || !password}>
              Sign in
            </Button>
          </form>
        )}

        <p className="mt-6 text-center text-xs text-slate-500">
          {challenge
            ? 'Lost your phone and your recovery codes? Ask the school office.'
            : 'Forgotten your password? Ask the school office to reset it.'}
        </p>
        {/* The dashboard points families to the website; the website does not advertise the dashboard. */}
        {portal() === 'ADMIN' && !challenge && (
          <p className="mt-2 text-center text-xs text-slate-500">
            Teachers, parents and pupils sign in on{' '}
            <a href={portalUrl('SCHOOL')} className="font-semibold text-brand-700 underline">
              the school’s website
            </a>
            .
          </p>
        )}
      </div>
    </div>
  );
}

/** Refused because the account belongs on the other app: where to go instead. */
function ElsewhereLink() {
  const other: Portal = portal() === 'ADMIN' ? 'SCHOOL' : 'ADMIN';
  return (
    <a href={portalUrl(other)} className="block text-center text-sm font-semibold text-brand-700 underline">
      Go to {PORTAL_NAME[other]}
    </a>
  );
}

/** The code from the authenticator app, or a recovery code. */
function CodeStep({ challenge, onRestart }: { challenge: MfaChallenge; onRestart: (reason: unknown) => void }) {
  const { completeMfa } = useAuth();
  const [method, setMethod] = useState<MfaMethod>('TOTP');
  const [code, setCode] = useState('');
  const [trust, setTrust] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await completeMfa(challenge, method, code.trim(), trust);
    } catch (caught) {
      // The challenge ran out, or the account was locked: back to the password.
      if (caught instanceof ApiError && (caught.code === 'NOT_AUTHENTICATED' || caught.code === 'ACCOUNT_LOCKED')) {
        onRestart(caught);
        return;
      }
      setError(caught);
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  const totp = method === 'TOTP';
  return (
    <form onSubmit={submit} className="space-y-4 rounded-lg bg-white p-6 shadow-sm ring-1 ring-slate-200" noValidate>
      <p className="text-sm text-slate-700">
        {totp
          ? 'Open your authenticator app and enter the 6-digit code it shows for this school.'
          : 'Enter one of the recovery codes you saved when you set up two-factor sign-in. Each works once.'}
      </p>
      <TextInput
        key={method}
        label={totp ? 'Code' : 'Recovery code'}
        name="code"
        autoComplete="one-time-code"
        inputMode={totp ? 'numeric' : 'text'}
        placeholder={totp ? '123456' : 'ABCD-EFGH'}
        autoFocus
        required
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      <Checkbox
        label="Don’t ask on this browser for 30 days"
        hint="Only on a computer or phone that is yours"
        checked={trust}
        onChange={(e) => setTrust(e.target.checked)}
      />
      {error !== null && <ErrorNotice error={error} />}
      <Button type="submit" className="w-full" busy={busy} disabled={code.trim().length < 6}>
        Verify
      </Button>
      <div className="flex justify-between text-sm">
        <button
          type="button"
          className="font-semibold text-brand-700 hover:underline"
          onClick={() => {
            setMethod(totp ? 'RECOVERY_CODE' : 'TOTP');
            setCode('');
            setError(null);
          }}
        >
          {totp ? 'Use a recovery code' : 'Use the app instead'}
        </button>
        <button type="button" className="text-slate-600 hover:underline" onClick={() => onRestart(null)}>
          Start again
        </button>
      </div>
    </form>
  );
}
