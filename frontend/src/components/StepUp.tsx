/**
 * "Confirm it is you": a fresh check before a sensitive action.
 *
 * Some actions (grading scales, changing how you sign in) need it in the last
 * ten minutes, even from someone already signed in. The API answers 403
 * STEP_UP_REQUIRED until then; this asks, tells the API, and lets the page
 * try again. With two-factor sign-in on it asks for a code, because then the
 * password alone will not do; without it, for the password.
 */

import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, call } from '../api/client';
import { ApiError } from '../api/errors';
import { useMe } from '../auth/AuthProvider';
import { Button, ErrorNotice, TextInput } from './ui';

export function needsStepUp(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'STEP_UP_REQUIRED';
}

export function StepUpPrompt({
  onConfirmed,
  reason = 'This is a sensitive action, so it checks it is really you.',
}: {
  onConfirmed: () => void;
  reason?: string;
}) {
  const me = useMe();
  const [secret, setSecret] = useState('');
  const [recovery, setRecovery] = useState(false);
  const withCode = me.mfaEnabled;
  const confirm = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/auth/step-up', {
          body: withCode
            ? { method: recovery ? 'RECOVERY_CODE' : 'TOTP', code: secret.trim() }
            : { method: 'PASSWORD', password: secret },
        }),
      ),
    onSuccess: () => {
      setSecret('');
      onConfirmed();
    },
    onError: () => setSecret(''),
  });

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        confirm.mutate();
      }}
      className="max-w-md space-y-4 rounded-lg bg-white p-5 shadow-sm ring-1 ring-slate-200"
    >
      <div>
        <h2 className="text-base font-semibold text-slate-900">Confirm it is you</h2>
        <p className="mt-1 text-sm text-slate-600">
          {reason} You will not be asked again for ten minutes.
        </p>
      </div>
      {withCode ? (
        <TextInput
          key={recovery ? 'recovery' : 'totp'}
          label={recovery ? 'Recovery code' : 'Code from your authenticator app'}
          autoComplete="one-time-code"
          inputMode={recovery ? 'text' : 'numeric'}
          required
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
      ) : (
        <TextInput
          label="Password"
          type="password"
          autoComplete="current-password"
          required
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
      )}
      <ErrorNotice error={confirm.error} shownFields={['password', 'code']} />
      <div className="flex items-center justify-between gap-3">
        <Button type="submit" busy={confirm.isPending} disabled={!secret.trim()}>
          Confirm
        </Button>
        {withCode && (
          <button
            type="button"
            className="text-sm font-semibold text-brand-700 hover:underline"
            onClick={() => {
              setRecovery((r) => !r);
              setSecret('');
            }}
          >
            {recovery ? 'Use the app instead' : 'Use a recovery code'}
          </button>
        )}
      </div>
    </form>
  );
}
