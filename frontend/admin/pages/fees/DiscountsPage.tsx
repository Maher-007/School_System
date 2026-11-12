/**
 * Discounts and scholarships: the schemes (what each is worth) and the awards
 * that give one to a pupil.
 *
 * Two people every time (A31): whoever asks for an award cannot approve it,
 * and approving asks the approver to confirm it is them. An approved award
 * goes on every bill prepared while it lasts; ending it leaves bills already
 * issued as they are.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, call, type Schemas } from '../../../src/api/client';
import { useMe } from '../../../src/auth/AuthProvider';
import { Dialog } from '../../../src/components/Dialog';
import { StepUpPrompt, needsStepUp } from '../../../src/components/StepUp';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorNotice,
  Loading,
  PageHeader,
  SelectInput,
  SuccessNotice,
  Table,
  TextArea,
  TextInput,
  td,
  th,
} from '../../../src/components/ui';
import { formatDateTime } from '../../../src/lib/format';
import { parseMoney } from '../../../src/lib/money';
import { KINDS, kindName, worthText } from '../../../src/pages/fees/shared';

type Award = Schemas['AwardOut'];
type Scheme = Schemas['DiscountSchemeOut'];

export function useAwards(query: { status?: 'PENDING'; studentId?: string } = {}) {
  return useQuery({
    queryKey: ['discount-awards', query],
    queryFn: () => call(() => api.GET('/api/v1/student-discount-awards', { params: { query } })),
  });
}

export function useSchemes(includeInactive = false) {
  return useQuery({
    queryKey: ['discount-schemes', includeInactive],
    queryFn: () => call(() => api.GET('/api/v1/discount-schemes', { params: { query: { includeInactive } } })),
  });
}

function terms(a: Award): string {
  return a.validToName ? `${a.validFromName} to ${a.validToName}` : `From ${a.validFromName}, until ended`;
}

export function DiscountsPage() {
  const [tab, setTab] = useState<'waiting' | 'all' | 'schemes'>('waiting');
  const [notice, setNotice] = useState<string | null>(null);
  const waiting = useAwards({ status: 'PENDING' });
  const count = waiting.data?.data.length;

  return (
    <>
      <Link to="/fees" className="mb-4 inline-block text-sm font-semibold text-brand-700">
        ← Fees
      </Link>
      <PageHeader
        title="Discounts and scholarships"
        description="Every award needs two people: whoever asks for it cannot approve it. Approved awards go on the bills prepared while they last."
      />
      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Show">
        {(
          [
            ['waiting', `Waiting for approval${count !== undefined ? ` (${count})` : ''}`],
            ['all', 'All awards'],
            ['schemes', 'Schemes'],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            role="tab"
            aria-selected={tab === value}
            variant={tab === value ? 'primary' : 'secondary'}
            onClick={() => {
              setNotice(null);
              setTab(value);
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      {notice && (
        <div className="mb-4">
          <SuccessNotice>{notice}</SuccessNotice>
        </div>
      )}
      {tab === 'waiting' && <Waiting query={waiting} onDone={setNotice} />}
      {tab === 'all' && <AllAwards onDone={setNotice} />}
      {tab === 'schemes' && <Schemes />}
    </>
  );
}

function Waiting({ query, onDone }: { query: ReturnType<typeof useAwards>; onDone: (message: string) => void }) {
  if (query.isPending) return <Loading />;
  if (query.error) return <ErrorNotice error={query.error} onRetry={() => query.refetch()} />;
  if (query.data.data.length === 0) {
    return <EmptyState title="Nothing waiting">Awards asked for on a pupil’s fees page wait here for a second person.</EmptyState>;
  }
  return (
    <div className="space-y-4">
      {query.data.data.map((a) => (
        <WaitingAward key={a.id} award={a} onDone={onDone} />
      ))}
    </div>
  );
}

function WaitingAward({ award: a, onDone }: { award: Award; onDone: (message: string) => void }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);
  const [reason, setReason] = useState('');
  const [confirmFirst, setConfirmFirst] = useState(false);
  const mine = a.requestedById === me.id;

  const finish = (message: string) => {
    setDeciding(null);
    onDone(message);
    void queryClient.invalidateQueries({ queryKey: ['discount-awards'] });
  };
  const approve = useMutation({
    mutationFn: () =>
      call(() => api.POST('/api/v1/student-discount-awards/{award_id}/approve', { params: { path: { award_id: a.id } } })),
    onSuccess: () => finish(`${a.schemeName} for ${a.studentName} is approved. Bills prepared from now on carry it.`),
    onError: (error) => setConfirmFirst(needsStepUp(error)),
  });
  const reject = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/student-discount-awards/{award_id}/revoke', {
          params: { path: { award_id: a.id } },
          body: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => finish(`${a.schemeName} for ${a.studentName} was turned down.`),
  });

  return (
    <Card
      title={`${a.studentName} · ${a.schemeName}`}
      actions={
        <>
          <Button
            variant="secondary"
            onClick={() => {
              setReason('');
              setDeciding('reject');
            }}
          >
            Turn down
          </Button>
          {!mine && (
            <Button
              onClick={() => {
                approve.reset();
                setConfirmFirst(false);
                setDeciding('approve');
              }}
            >
              Approve
            </Button>
          )}
        </>
      }
    >
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">Worth</dt>
          <dd className="font-medium text-slate-900">{worthText(a)}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">For</dt>
          <dd className="text-slate-900">{terms(a)}</dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs uppercase tracking-wide text-slate-500">Why</dt>
          <dd className="text-slate-800">{a.reason}</dd>
        </div>
      </dl>
      <p className="mt-3 text-xs text-slate-500">
        {a.admissionNumber} · {kindName(a.kind)} · asked by {a.requestedByName}, {formatDateTime(a.requestedAt)}
        {mine && ' · you asked, so somebody else approves it'}
      </p>

      <Dialog
        open={deciding !== null}
        title={deciding === 'approve' ? 'Approve this award?' : 'Turn this award down?'}
        onClose={() => setDeciding(null)}
      >
        {deciding === 'approve' && confirmFirst ? (
          <StepUpPrompt
            reason="Approving a discount takes money off a pupil’s bills, so it checks it is really you."
            onConfirmed={() => {
              setConfirmFirst(false);
              approve.mutate();
            }}
          />
        ) : deciding === 'approve' ? (
          <div className="space-y-4">
            <p className="text-sm text-slate-700">
              {a.studentName} gets {worthText(a).toLowerCase()} ({a.schemeName}), {terms(a).toLowerCase()}. Bills prepared from
              now on carry it; bills already issued stay as they are.
            </p>
            <ErrorNotice error={needsStepUp(approve.error) ? null : approve.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDeciding(null)}>
                Cancel
              </Button>
              <Button busy={approve.isPending} onClick={() => approve.mutate()}>
                Approve
              </Button>
            </div>
          </div>
        ) : (
          <ReasonForm
            label="Why"
            hint={`${a.requestedByName} will see this`}
            reason={reason}
            setReason={setReason}
            error={reject.error}
            busy={reject.isPending}
            submit="Turn it down"
            onSubmit={() => reject.mutate()}
            onCancel={() => setDeciding(null)}
          />
        )}
      </Dialog>
    </Card>
  );
}

function ReasonForm({
  label,
  hint,
  reason,
  setReason,
  error,
  busy,
  submit,
  onSubmit,
  onCancel,
}: {
  label: string;
  hint?: string;
  reason: string;
  setReason: (value: string) => void;
  error: unknown;
  busy: boolean;
  submit: string;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <TextArea label={label} required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} hint={hint} />
      <ErrorNotice error={error} shownFields={['reason']} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="danger" busy={busy} disabled={reason.trim().length < 3}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

function AllAwards({ onDone }: { onDone: (message: string) => void }) {
  const awards = useAwards();
  const [ending, setEnding] = useState<Award | null>(null);
  if (awards.isPending) return <Loading />;
  if (awards.error) return <ErrorNotice error={awards.error} onRetry={() => awards.refetch()} />;
  if (awards.data.data.length === 0) return <EmptyState title="No awards yet" />;
  return (
    <Card>
      <AwardsTable awards={awards.data.data} onEnd={setEnding} showPupil />
      <Dialog open={ending !== null} title={`End ${ending?.schemeName ?? 'this award'}?`} onClose={() => setEnding(null)}>
        {ending && (
          <EndAward
            award={ending}
            onDone={(message) => {
              setEnding(null);
              onDone(message);
            }}
            onCancel={() => setEnding(null)}
          />
        )}
      </Dialog>
    </Card>
  );
}

export function AwardsTable({
  awards,
  onEnd,
  showPupil = false,
}: {
  awards: Award[];
  onEnd?: (award: Award) => void;
  showPupil?: boolean;
}) {
  return (
    <Table
      head={
        <tr>
          {showPupil && <th className={th}>Pupil</th>}
          <th className={th}>Award</th>
          <th className={th}>For</th>
          <th className={th}>Status</th>
          {onEnd && (
            <th className={th}>
              <span className="sr-only">End</span>
            </th>
          )}
        </tr>
      }
    >
      {awards.map((a) => (
        <tr key={a.id}>
          {showPupil && (
            <td className={td}>
              <Link to={`/fees/pupils/${a.studentId}`} className="font-medium text-brand-700 hover:underline">
                {a.studentName}
              </Link>
              <span className="block text-xs text-slate-500">{a.admissionNumber}</span>
            </td>
          )}
          <td className={td}>
            <span className="font-medium">{a.schemeName}</span>
            <span className="block text-xs text-slate-500">{worthText(a)}</span>
          </td>
          <td className={`${td} text-xs`}>{terms(a)}</td>
          <td className={td}>
            <Badge status={a.status}>{a.status === 'PENDING' ? 'Waiting' : undefined}</Badge>
            {(a.approvedByName || a.revokedByName) && (
              <span className="block text-xs text-slate-500">
                {a.revokedByName ? `by ${a.revokedByName}: ${a.revokeReason}` : `by ${a.approvedByName}`}
              </span>
            )}
          </td>
          {onEnd && (
            <td className={`${td} text-right`}>
              {a.status === 'APPROVED' && (
                <Button variant="dangerGhost" onClick={() => onEnd(a)} aria-label={`End ${a.schemeName} for ${a.studentName}`}>
                  End
                </Button>
              )}
            </td>
          )}
        </tr>
      ))}
    </Table>
  );
}

export function EndAward({
  award,
  onDone,
  onCancel,
}: {
  award: Award;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const end = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/student-discount-awards/{award_id}/revoke', {
          params: { path: { award_id: award.id } },
          body: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['discount-awards'] });
      onDone(`${award.schemeName} for ${award.studentName} has ended. Bills already issued keep it.`);
    },
  });
  return (
    <>
      <p className="mb-4 text-sm text-slate-700">
        Bills prepared from now on will not carry it. Bills already issued keep their discount.
      </p>
      <ReasonForm
        label="Why"
        reason={reason}
        setReason={setReason}
        error={end.error}
        busy={end.isPending}
        submit="End it"
        onSubmit={() => end.mutate()}
        onCancel={onCancel}
      />
    </>
  );
}

// ── Schemes ─────────────────────────────────────────────────────────────────

function Schemes() {
  const queryClient = useQueryClient();
  const [showOff, setShowOff] = useState(false);
  const [adding, setAdding] = useState(false);
  const schemes = useSchemes(showOff);
  const categories = useQuery({
    queryKey: ['fee-categories'],
    queryFn: () => call(() => api.GET('/api/v1/fee-categories')),
  });
  const toggle = useMutation({
    mutationFn: (s: Scheme) =>
      call(() =>
        api.PATCH('/api/v1/discount-schemes/{scheme_id}', {
          params: { path: { scheme_id: s.id } },
          body: { isActive: !s.isActive },
        }),
      ),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['discount-schemes'] }),
  });
  const covers = (s: Scheme) =>
    s.feeCategoryIds.length === 0
      ? 'Every fee'
      : s.feeCategoryIds.map((id) => categories.data?.data.find((c) => c.id === id)?.name ?? '…').join(', ');

  return (
    <>
      <p className="mb-3 text-sm text-slate-600">
        Switching a scheme off stops it being given to anyone new. Awards already approved carry on until they are ended.
      </p>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Checkbox label="Show schemes that are switched off" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} />
        <Button onClick={() => setAdding(true)}>New scheme</Button>
      </div>
      {schemes.isPending && <Loading />}
      <ErrorNotice error={schemes.error ?? toggle.error} onRetry={() => schemes.refetch()} />
      {schemes.data && schemes.data.data.length === 0 && (
        <EmptyState title="No schemes yet">A scheme says what a discount is worth; then it can be given to pupils.</EmptyState>
      )}
      {schemes.data && schemes.data.data.length > 0 && (
        <Card>
          <Table
            head={
              <tr>
                <th className={th}>Scheme</th>
                <th className={th}>Worth</th>
                <th className={th}>Covers</th>
                <th className={th}>
                  <span className="sr-only">Switch</span>
                </th>
              </tr>
            }
          >
            {schemes.data.data.map((s) => (
              <tr key={s.id} className={s.isActive ? '' : 'text-slate-400'}>
                <td className={td}>
                  <span className="font-medium">{s.name}</span> {!s.isActive && <Badge status="CANCELLED">Off</Badge>}
                  <span className="block text-xs text-slate-500">
                    {kindName(s.kind)}
                    {s.sponsorName ? ` · ${s.sponsorName}` : ''}
                  </span>
                </td>
                <td className={td}>{worthText(s)}</td>
                <td className={`${td} text-xs`}>{covers(s)}</td>
                <td className={`${td} text-right`}>
                  <Button
                    variant={s.isActive ? 'dangerGhost' : 'ghost'}
                    busy={toggle.isPending && toggle.variables?.id === s.id}
                    onClick={() => toggle.mutate(s)}
                    aria-label={`${s.isActive ? 'Switch off' : 'Switch on'} ${s.name}`}
                  >
                    {s.isActive ? 'Switch off' : 'Switch on'}
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      <Dialog open={adding} title="New discount scheme" onClose={() => setAdding(false)} wide>
        {adding && <NewScheme categories={categories.data?.data ?? []} onDone={() => setAdding(false)} />}
      </Dialog>
    </>
  );
}

/** "50", "12.5" → basis points; null unless a share from 0.01% to 100%. */
export function parsePercent(text: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/%$/, '').trim());
  if (!match) return null;
  const bp = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return bp >= 1 && bp <= 10000 ? bp : null;
}

function NewScheme({ categories, onDone }: { categories: Schemas['CategoryOut'][]; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    name: '',
    kind: 'SCHOLARSHIP' as Schemas['CreateDiscountScheme']['kind'],
    calcMethod: 'PERCENT' as 'PERCENT' | 'FIXED',
    value: '',
    cap: '',
    sponsorName: '',
  });
  const [covered, setCovered] = useState<string[]>([]);
  const percent = form.calcMethod === 'PERCENT';
  const bp = percent ? parsePercent(form.value) : null;
  const amount = percent ? null : parseMoney(form.value);
  const cap = form.cap.trim() ? parseMoney(form.cap) : null;
  const valueOk = percent ? bp !== null : amount !== null;
  const capOk = !form.cap.trim() || cap !== null;
  const create = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/discount-schemes', {
          body: {
            name: form.name.trim(),
            kind: form.kind,
            calcMethod: form.calcMethod,
            percentBp: bp,
            fixedAmountMinor: amount,
            maxAmountMinor: percent ? cap : null,
            sponsorName: form.sponsorName.trim() || null,
            feeCategoryIds: covered,
          },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['discount-schemes'] });
      onDone();
    },
  });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <p className="text-sm text-slate-600">What a scheme is worth cannot change once made: a different value is a new scheme.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextInput label="Name" required value={form.name} onChange={set('name')} />
        <SelectInput label="Kind" value={form.kind} onChange={set('kind')}>
          {KINDS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectInput>
        <SelectInput label="Takes off" value={form.calcMethod} onChange={set('calcMethod')}>
          <option value="PERCENT">A percentage of each fee</option>
          <option value="FIXED">A fixed amount from each bill</option>
        </SelectInput>
        <TextInput
          label={percent ? 'Percentage' : 'Amount (GH₵)'}
          required
          inputMode="decimal"
          value={form.value}
          onChange={set('value')}
          error={form.value && !valueOk ? (percent ? 'Give a percentage like 50 or 12.5' : 'Give an amount like 500') : undefined}
        />
        {percent && (
          <TextInput
            label="At most, per bill (GH₵, optional)"
            inputMode="decimal"
            value={form.cap}
            onChange={set('cap')}
            error={capOk ? undefined : 'Give an amount like 1,000'}
          />
        )}
        <TextInput label="Sponsor (optional)" value={form.sponsorName} onChange={set('sponsorName')} />
      </div>
      <fieldset>
        <legend className="text-sm font-medium text-slate-700">Covers</legend>
        <p className="mb-2 text-xs text-slate-500">Tick none for every fee on the bill.</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {categories
            .filter((c) => c.isActive)
            .map((c) => (
              <Checkbox
                key={c.id}
                label={c.name}
                checked={covered.includes(c.id)}
                onChange={(e) =>
                  setCovered((list) => (e.target.checked ? [...list, c.id] : list.filter((id) => id !== c.id)))
                }
              />
            ))}
        </div>
      </fieldset>
      <ErrorNotice error={create.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={create.isPending} disabled={form.name.trim().length < 2 || !valueOk || !capOk}>
          Make the scheme
        </Button>
      </div>
    </form>
  );
}
