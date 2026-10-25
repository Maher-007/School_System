/**
 * Security settings, for every role: two-factor sign-in, the browsers that
 * may skip it, and signing out everywhere.
 *
 * Changing how the account signs in asks for a fresh confirmation first (the
 * API insists), so a session left open on someone else's computer cannot be
 * used to put a different phone on the account.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, call, type Schemas } from '../api/client';
import { ApiError } from '../api/errors';
import { useAuth, useMe } from '../auth/AuthProvider';
import { Dialog } from '../components/Dialog';
import { StepUpPrompt, needsStepUp } from '../components/StepUp';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Loading,
  PageHeader,
  SuccessNotice,
  Table,
  TextInput,
  td,
  th,
} from '../components/ui';
import { formatDate, formatDateTime } from '../lib/format';

const CHANGING = 'Changing how you sign in is a sensitive action, so it checks it is really you.';

export function SecurityPage() {
  return (
    <>
      <PageHeader title="Security" description="How you sign in, and where you are signed in." />
      <div className="space-y-6">
        <TwoFactorCard />
        <TrustedDevicesCard />
        <SignOutEverywhereCard />
      </div>
    </>
  );
}

// ── Two-factor sign-in ──────────────────────────────────────────────────────

type Action = 'enrol' | 'remove' | 'codes';

function TwoFactorCard() {
  const queryClient = useQueryClient();
  const { reloadMe } = useAuth();
  const security = useQuery({
    queryKey: ['me', 'security'],
    queryFn: () => call(() => api.GET('/api/v1/me/security')),
  });
  const [enrolment, setEnrolment] = useState<Schemas['EnrolmentOut'] | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [removing, setRemoving] = useState<Schemas['FactorOut'] | null>(null);
  // The action waiting on a fresh confirmation, if any.
  const [stepUpFor, setStepUpFor] = useState<Action | null>(null);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['me', 'security'] });
    await reloadMe();
  };
  const askFirst = (action: Action) => (error: unknown) => {
    if (needsStepUp(error)) setStepUpFor(action);
  };

  const enrol = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/me/mfa/totp/enrol')),
    onSuccess: (data) => {
      setEnrolment(data);
      setConfirmCode('');
    },
    onError: askFirst('enrol'),
  });
  const confirm = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/me/mfa/totp/confirm', { body: { code: confirmCode.trim() } })),
    onSuccess: async (data) => {
      setEnrolment(null);
      setCodes(data.recoveryCodes);
      await refresh();
    },
    onError: () => setConfirmCode(''),
  });
  const remove = useMutation({
    mutationFn: (factorId: string) =>
      call(() => api.DELETE('/api/v1/me/mfa/factors/{factor_id}', { params: { path: { factor_id: factorId } } })),
    onSuccess: async () => {
      setRemoving(null);
      await refresh();
    },
    onError: askFirst('remove'),
  });
  const newCodes = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/me/mfa/recovery-codes')),
    onSuccess: async (data) => {
      setCodes(data.recoveryCodes);
      await refresh();
    },
    onError: askFirst('codes'),
  });

  const retry = (action: Action) => {
    setStepUpFor(null);
    if (action === 'enrol') enrol.mutate();
    if (action === 'codes') newCodes.mutate();
    if (action === 'remove' && removing) remove.mutate(removing.id);
  };

  const s = security.data;
  const graceUntil = s?.mfaGraceUntil ? new Date(s.mfaGraceUntil) : null;
  const overdue = graceUntil !== null && graceUntil.getTime() <= Date.now();

  return (
    <Card
      title="Two-factor sign-in"
      actions={s && (s.mfaEnabled ? <Badge status="ACTIVE">On</Badge> : <Badge status="SUBMITTED">Off</Badge>)}
    >
      {security.isPending && <Loading />}
      <ErrorNotice error={security.error} onRetry={() => security.refetch()} />

      {s && s.mfaRequired && !s.mfaEnabled && (
        <p className="mb-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
          {overdue
            ? 'Your role needs two-factor sign-in, and the time to set it up has passed. Until you do, this page is the only one that works.'
            : `Your role needs two-factor sign-in.${graceUntil ? ` Set it up by ${formatDate(graceUntil.toISOString())}.` : ''}`}
        </p>
      )}

      {codes ? (
        <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
      ) : stepUpFor && stepUpFor !== 'remove' ? (
        <StepUpPrompt reason={CHANGING} onConfirmed={() => retry(stepUpFor)} />
      ) : enrolment ? (
        <form
          className="space-y-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            confirm.mutate();
          }}
        >
          <ol className="list-decimal space-y-4 pl-5 text-sm text-slate-700">
            <li>
              Install an authenticator app on your phone if you do not have one: Google Authenticator, Microsoft
              Authenticator, or any other.
            </li>
            <li>
              In the app, add an account and scan this code.
              <img src={enrolment.qrImage} alt="QR code to scan with your authenticator app" className="mt-3 h-48 w-48 rounded ring-1 ring-slate-200" />
              <p className="mt-2 text-xs text-slate-500">
                Cannot scan it? Choose to type a key instead, and enter:{' '}
                <span className="font-mono text-sm tracking-wider text-slate-800">
                  {enrolment.secret.match(/.{1,4}/g)?.join(' ')}
                </span>
              </p>
            </li>
            <li>Enter the 6-digit code the app now shows.</li>
          </ol>
          <div className="max-w-xs">
            <TextInput
              label="Code"
              autoComplete="one-time-code"
              inputMode="numeric"
              required
              value={confirmCode}
              onChange={(e) => setConfirmCode(e.target.value)}
              error={confirm.error instanceof ApiError ? confirm.error.fieldError('code') : undefined}
            />
          </div>
          <ErrorNotice error={confirm.error} shownFields={['code']} />
          <div className="flex gap-2">
            <Button type="submit" busy={confirm.isPending} disabled={confirmCode.trim().length < 6}>
              Turn on two-factor sign-in
            </Button>
            <Button variant="secondary" onClick={() => setEnrolment(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : s && !s.mfaEnabled ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            With two-factor sign-in, signing in takes your password <em>and</em> a code from an app on your phone.
            Someone who learns your password still cannot get in.
          </p>
          <ErrorNotice error={needsStepUp(enrol.error) ? null : enrol.error} />
          <Button busy={enrol.isPending} onClick={() => enrol.mutate()}>
            Set up an authenticator app
          </Button>
        </div>
      ) : s ? (
        <div className="space-y-4">
          <Table
            head={
              <tr>
                <th className={th}>Method</th>
                <th className={th}>Added</th>
                <th className={th}>Last used</th>
                <th className={th} />
              </tr>
            }
          >
            {s.factors.map((f) => (
              <tr key={f.id}>
                <td className={`${td} font-medium`}>{f.label}</td>
                <td className={td}>{formatDate(f.verifiedAt)}</td>
                <td className={td}>{formatDateTime(f.lastUsedAt)}</td>
                <td className={`${td} text-right`}>
                  <Button
                    variant="dangerGhost"
                    onClick={() => {
                      remove.reset();
                      setStepUpFor(null);
                      setRemoving(f);
                    }}
                  >
                    Remove
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-700">
              <strong>{s.recoveryCodesLeft}</strong> of 10 recovery codes left, for signing in without your phone.
            </p>
            <Button variant="secondary" busy={newCodes.isPending} onClick={() => newCodes.mutate()}>
              Make new recovery codes
            </Button>
          </div>
          <ErrorNotice error={needsStepUp(newCodes.error) ? null : newCodes.error} />
        </div>
      ) : null}

      <Dialog open={removing !== null} title="Remove your authenticator app?" onClose={() => setRemoving(null)}>
        {stepUpFor === 'remove' ? (
          <StepUpPrompt reason={CHANGING} onConfirmed={() => retry('remove')} />
        ) : (
          <>
            <p className="text-sm text-slate-700">
              Signing in will need only your password again, and your recovery codes stop working.
            </p>
            <div className="mt-3">
              <ErrorNotice error={needsStepUp(remove.error) ? null : remove.error} />
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button variant="danger" busy={remove.isPending} onClick={() => removing && remove.mutate(removing.id)}>
                Remove it
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </Card>
  );
}

/** Shown once: the API keeps only their hashes. */
function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');
  return (
    <div className="space-y-4">
      <SuccessNotice>Two-factor sign-in is on.</SuccessNotice>
      <div>
        <h3 className="text-sm font-semibold text-slate-900">Save your recovery codes</h3>
        <p className="mt-1 text-sm text-slate-700">
          If you lose your phone, each of these signs you in once instead of a code. They are shown only now: write
          them down or download them, and keep them somewhere safe.
        </p>
      </div>
      <ul aria-label="Recovery codes" className="grid max-w-md grid-cols-2 gap-2 rounded-md bg-slate-50 p-4 font-mono text-sm ring-1 ring-inset ring-slate-200">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <a
          className="inline-flex items-center rounded-md px-3.5 py-2 text-sm font-semibold text-slate-800 ring-1 ring-inset ring-slate-300 hover:bg-slate-50"
          href={`data:text/plain;charset=utf-8,${encodeURIComponent(`School Management System recovery codes\n\n${text}\n`)}`}
          download="recovery-codes.txt"
        >
          Download
        </a>
        <Button onClick={onDone}>I have saved them</Button>
      </div>
    </div>
  );
}

// ── Trusted browsers ────────────────────────────────────────────────────────

function TrustedDevicesCard() {
  const queryClient = useQueryClient();
  const devices = useQuery({
    queryKey: ['me', 'trusted-devices'],
    queryFn: () => call(() => api.GET('/api/v1/me/trusted-devices')),
  });
  const forget = useMutation({
    mutationFn: (id: string | null) =>
      id
        ? call(() => api.DELETE('/api/v1/me/trusted-devices/{device_id}', { params: { path: { device_id: id } } }))
        : call(() => api.DELETE('/api/v1/me/trusted-devices')),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['me', 'trusted-devices'] }),
  });
  const list = devices.data?.data ?? [];

  return (
    <Card
      title="Browsers that skip the code"
      actions={
        list.length > 1 && (
          <Button variant="secondary" busy={forget.isPending && forget.variables === null} onClick={() => forget.mutate(null)}>
            Forget all
          </Button>
        )
      }
    >
      {devices.isPending && <Loading />}
      <ErrorNotice error={devices.error ?? forget.error} />
      {devices.data && list.length === 0 && (
        <EmptyState title="None">
          When you tick “Don’t ask on this browser” while signing in, that browser appears here for 30 days.
        </EmptyState>
      )}
      {list.length > 0 && (
        <Table
          head={
            <tr>
              <th className={th}>Browser</th>
              <th className={th}>Added</th>
              <th className={th}>Last used</th>
              <th className={th}>Until</th>
              <th className={th} />
            </tr>
          }
        >
          {list.map((d) => (
            <tr key={d.id}>
              <td className={`${td} font-medium`}>{d.label}</td>
              <td className={td}>{formatDate(d.createdAt)}</td>
              <td className={td}>{formatDateTime(d.lastUsedAt)}</td>
              <td className={td}>{formatDate(d.expiresAt)}</td>
              <td className={`${td} text-right`}>
                <Button variant="dangerGhost" busy={forget.isPending && forget.variables === d.id} onClick={() => forget.mutate(d.id)}>
                  Forget
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function SignOutEverywhereCard() {
  const { signOut } = useAuth();
  const me = useMe();
  const [busy, setBusy] = useState(false);
  return (
    <Card title="Signed in elsewhere?">
      <p className="mb-4 text-sm text-slate-700">
        Signs {me.firstName} out on every computer and phone, including this one. Use it if you signed in somewhere
        and cannot get back to sign out.
      </p>
      <Button
        variant="secondary"
        busy={busy}
        onClick={async () => {
          setBusy(true);
          await signOut({ everywhere: true });
        }}
      >
        Sign out on all devices
      </Button>
    </Card>
  );
}
