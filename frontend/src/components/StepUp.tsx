/**
 * "Confirm it is you": a fresh password check before a sensitive action.
 *
 * Some permissions (grading scales, for one) need a password re-entered in
 * the last ten minutes, even from someone already signed in. The API answers
 * 403 STEP_UP_REQUIRED until it has been; this asks for the password, tells
 * the API, and lets the page try again.
 */

import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, call } from '../api/client';
import { ApiError } from '../api/errors';
import { Button, ErrorNotice, TextInput } from './ui';

export function needsStepUp(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'STEP_UP_REQUIRED';
}

export function StepUpPrompt({ onConfirmed }: { onConfirmed: () => void }) {
  const [password, setPassword] = useState('');
  const confirm = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/auth/step-up', { body: { method: 'PASSWORD', password } })),
    onSuccess: () => {
      setPassword('');
      onConfirmed();
    },
    onError: () => setPassword(''),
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
          This page changes how scores become grades, so it asks for your password again. You will not be asked
          again for ten minutes.
        </p>
      </div>
      <TextInput
        label="Password"
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <ErrorNotice error={confirm.error} shownFields={['password']} />
      <Button type="submit" busy={confirm.isPending} disabled={!password}>
        Confirm
      </Button>
    </form>
  );
}
