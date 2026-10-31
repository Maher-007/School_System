/**
 * The small set of building blocks every page uses, so the app looks and
 * behaves the same everywhere: one button, one field, one way to show an
 * error.
 */

import {
  useId,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { ApiError } from '../api/errors';
import { humanise } from '../lib/format';

function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

// ── Buttons ─────────────────────────────────────────────────────────────────

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'dangerGhost';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-brand-700 text-white hover:bg-brand-800 disabled:bg-brand-700/50',
  secondary:
    'bg-white text-slate-800 ring-1 ring-inset ring-slate-300 hover:bg-slate-50 disabled:text-slate-400',
  danger: 'bg-red-700 text-white hover:bg-red-800 disabled:bg-red-700/50',
  ghost: 'text-slate-700 hover:bg-slate-100 disabled:text-slate-400',
  /** A quiet button that removes or ends something: Remove, Drop, Retire. */
  dangerGhost: 'text-red-700 hover:bg-red-50 disabled:text-red-300',
};

export function Button({
  variant = 'primary',
  busy = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-md px-3.5 py-2 text-sm font-semibold',
        'transition-colors disabled:cursor-not-allowed',
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {busy && <Spinner size="sm" />}
      {children}
    </button>
  );
}

// ── Form fields ─────────────────────────────────────────────────────────────

const CONTROL =
  'block w-full rounded-md border-0 px-3 py-2 text-sm text-slate-900 ring-1 ring-inset ring-slate-300 ' +
  'placeholder:text-slate-400 focus:ring-2 focus:ring-inset focus:ring-brand-600 disabled:bg-slate-50 ' +
  'aria-[invalid=true]:ring-red-500';

interface FieldProps {
  label: string;
  hint?: string;
  error?: string | undefined;
  /**
   * For the second and later rows of a form laid out as a table: the label is
   * shown on a phone, where rows stack, and only read aloud on a wider screen,
   * where the first row's labels head the columns.
   */
  hideLabel?: boolean;
  /** The control; receives the generated id so the label points at it. */
  children: (id: string, describedBy: string | undefined) => ReactNode;
}

export function Field({ label, hint, error, hideLabel = false, children }: FieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className={cx('block text-sm font-medium text-slate-700', hideLabel && 'sm:sr-only')}>
        {label}
      </label>
      {children(id, describedBy)}
      {hint && !error && (
        <p id={hintId} className="text-xs text-slate-500">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="text-xs font-medium text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

type WithField = { label: string; hint?: string; error?: string | undefined; hideLabel?: boolean };

export function TextInput({ label, hint, error, hideLabel, ...rest }: InputHTMLAttributes<HTMLInputElement> & WithField) {
  return (
    <Field label={label} hint={hint} error={error} hideLabel={hideLabel}>
      {(id, describedBy) => (
        <input
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={CONTROL}
          {...rest}
        />
      )}
    </Field>
  );
}

export function SelectInput({
  label,
  hint,
  error,
  children,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & WithField) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(id, describedBy) => (
        <select
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={CONTROL}
          {...rest}
        >
          {children}
        </select>
      )}
    </Field>
  );
}

export function TextArea({ label, hint, error, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & WithField) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(id, describedBy) => (
        <textarea
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={CONTROL}
          {...rest}
        />
      )}
    </Field>
  );
}

export function Checkbox({
  label,
  hint,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: ReactNode; hint?: string }) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 accent-brand-700"
        {...rest}
      />
      <label htmlFor={id} className="text-sm text-slate-800">
        {label}
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </label>
    </div>
  );
}

// ── Layout ──────────────────────────────────────────────────────────────────

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {description && <p className="mt-1 text-sm text-slate-600">{description}</p>}
      </div>
      {actions && <div className="no-print flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Card({
  title,
  actions,
  children,
  className,
}: {
  title?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  // Named by its title, so a screen reader can list and jump between cards.
  const headingId = useId();
  return (
    <section
      aria-labelledby={title ? headingId : undefined}
      className={cx('rounded-lg bg-white shadow-sm ring-1 ring-slate-200', className)}
    >
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          {title && (
            <h2 id={headingId} className="text-base font-semibold text-slate-900">
              {title}
            </h2>
          )}
          {actions && <div className="no-print flex gap-2">{actions}</div>}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

/** A table that scrolls sideways on a phone rather than squashing its columns. */
export function Table({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <div className="-mx-4 overflow-x-auto">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-600">
          {head}
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">{children}</tbody>
      </table>
    </div>
  );
}

export const th = 'px-4 py-2.5 whitespace-nowrap';
export const td = 'px-4 py-2.5 align-middle';

// ── Status ──────────────────────────────────────────────────────────────────

const TONES: Record<string, string> = {
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-600/20',
  amber: 'bg-amber-50 text-amber-800 ring-amber-600/20',
  blue: 'bg-sky-50 text-sky-800 ring-sky-600/20',
  red: 'bg-red-50 text-red-800 ring-red-600/20',
  slate: 'bg-slate-100 text-slate-700 ring-slate-500/20',
};

const STATUS_TONE: Record<string, keyof typeof TONES> = {
  ACTIVE: 'green',
  OPEN: 'green',
  PUBLISHED: 'green',
  PRESENT: 'green',
  HELD: 'green',
  SUBMITTED: 'amber',
  ADMIN_REVIEWED: 'amber',
  MARKS_ENTRY_CLOSED: 'amber',
  LATE: 'amber',
  LOCKED: 'blue',
  CLOSED: 'blue',
  EXCUSED: 'blue',
  ABSENT: 'red',
  CANCELLED: 'red',
  WITHDRAWN: 'red',
  SUSPENDED: 'red',
  DEACTIVATED: 'red',
  // Bills
  PAID: 'green',
  PARTIALLY_PAID: 'amber',
  ISSUED: 'blue',
  VOID: 'red',
  OVERDUE: 'red',
  REVERSED: 'red',
  // Discount awards, refunds, adjustments
  PENDING: 'amber',
  APPROVED: 'green',
  REVOKED: 'red',
  // Timetable generation
  QUEUED: 'blue',
  RUNNING: 'blue',
  SUCCEEDED: 'green',
  PARTIAL: 'amber',
  FAILED: 'red',
  APPLIED: 'green',
  // Calendar
  PROVISIONAL: 'amber',
  CONFIRMED: 'green',
  SCHEDULED: 'blue',
};

export type Tone = keyof typeof TONES;

/** A status's own colour, or `tone` for one that is not a status (an event's kind). */
export function Badge({ status, tone: asked, children }: { status?: string; tone?: string; children?: ReactNode }) {
  const tone = TONES[asked && asked in TONES ? asked : (status && STATUS_TONE[status]) || 'slate'];
  return (
    <span
      className={cx(
        'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ring-inset whitespace-nowrap',
        tone,
      )}
    >
      {children ?? humanise(status)}
    </span>
  );
}

// ── Feedback ────────────────────────────────────────────────────────────────

export function Spinner({ size = 'md', label }: { size?: 'sm' | 'md'; label?: string }) {
  const box = size === 'sm' ? 'h-4 w-4' : 'h-6 w-6';
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-slate-600">
      <span
        aria-hidden="true"
        className={cx(box, 'animate-spin rounded-full border-2 border-current border-r-transparent')}
      />
      <span className={label ? '' : 'sr-only'}>{label ?? 'Loading'}</span>
    </span>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex justify-center py-10">
      <Spinner label={label} />
    </div>
  );
}

/**
 * An error as the API worded it, with the reference support can look up.
 * The wording is written for the reader by the server, so it is shown as is.
 *
 * Field errors a form already shows beside its inputs are named in
 * `shownFields` and left out here; the rest are listed, including the ones
 * about the form as a whole ("Give the date the pupil left"), which carry no
 * field name at all.
 */
export function ErrorNotice({
  error,
  onRetry,
  shownFields = [],
}: {
  error: unknown;
  onRetry?: () => void;
  shownFields?: string[];
}) {
  if (!error) return null;
  const apiError = error instanceof ApiError ? error : null;
  const unshown = apiError?.fieldErrors.filter((e) => !shownFields.includes(e.field)) ?? [];
  return (
    <div role="alert" className="rounded-md bg-red-50 p-4 text-sm text-red-800 ring-1 ring-inset ring-red-200">
      <p className="font-semibold">{apiError?.title ?? 'Something went wrong'}</p>
      <p className="mt-1">{apiError?.message ?? 'Please try again.'}</p>
      {unshown.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5">
          {unshown.map((e, i) => (
            <li key={`${e.field}-${i}`}>{e.message.replace(/^Value error, /, '')}</li>
          ))}
        </ul>
      )}
      {apiError?.requestId && (
        <p className="mt-2 text-xs text-red-700">
          Reference: <span className="font-mono">{apiError.requestId}</span>
        </p>
      )}
      {onRetry && (
        <Button variant="secondary" className="mt-3" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function SuccessNotice({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-md bg-emerald-50 p-3 text-sm font-medium text-emerald-800 ring-1 ring-inset ring-emerald-200"
    >
      {children}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border-2 border-dashed border-slate-200 px-6 py-10 text-center">
      <p className="text-sm font-semibold text-slate-800">{title}</p>
      {children && <div className="mt-1 text-sm text-slate-600">{children}</div>}
    </div>
  );
}
