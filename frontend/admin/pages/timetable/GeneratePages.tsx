/**
 * Generating a timetable: ask, review, apply.
 *
 * The generator proposes; nothing on the timetable changes until someone has
 * looked at the proposal and applied it. A run is for the whole term, or for
 * some classes, teachers or subjects only: then everything else stays where
 * it is and is worked around. Pinned lessons always stay.
 *
 * The review shows what it placed, week by week, what it could not place and
 * why, and the soft rules it had to bend (a teacher's "rather not", a subject
 * twice in a day), so they can be fixed by hand after applying.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, call, type Schemas } from '../../../src/api/client';
import { useCan } from '../../../src/auth/AuthProvider';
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
  TextInput,
} from '../../../src/components/ui';
import { formatDate, formatDateTime } from '../../../src/lib/format';
import { bands, dayName, hhmm, unique } from '../../../src/pages/timetable/lookups';

type Timetable = Schemas['TimetableOut'];
type Run = Schemas['RunOut'];
type Scope = NonNullable<Schemas['StartRun']['scope']>;
type Named = { id: string; name: string };

const SCOPES: [Scope, string][] = [
  ['FULL', 'The whole term'],
  ['CLASS_GROUPS', 'Some classes'],
  ['TEACHERS', 'Some teachers'],
  ['OFFERINGS', 'Some subjects'],
];

const WORKING = new Set(['QUEUED', 'RUNNING']);

function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function choicesFor(t: Timetable, scope: Scope): Named[] {
  if (scope === 'CLASS_GROUPS') return unique(t.offerings.flatMap((o) => o.classGroups));
  if (scope === 'TEACHERS') return unique(t.offerings.flatMap((o) => o.teachers));
  if (scope === 'OFFERINGS') {
    return t.offerings
      .map((o) => ({ id: o.offeringId, name: `${o.courseName} · ${o.classGroups.map((c) => c.name).join(', ') || 'no class'}` }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return [];
}

// ── Asking for a run ────────────────────────────────────────────────────────

export function GenerateTimetable({ timetable: t, onClose }: { timetable: Timetable; onClose: () => void }) {
  const navigate = useNavigate();
  const [scope, setScope] = useState<Scope>('FULL');
  const [chosen, setChosen] = useState<string[]>([]);
  const [seconds, setSeconds] = useState('8');
  const [perDay, setPerDay] = useState('6');
  const choices = choicesFor(t, scope);
  const pinned = t.entries.filter((e) => e.isLocked).length;
  const start = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/timetable-runs', {
          body: {
            timetableId: t.id,
            scope,
            scopeIds: scope === 'FULL' ? [] : chosen,
            timeLimitSeconds: Number(seconds),
            maxPeriodsPerDay: Number(perDay),
          },
        }),
      ),
    onSuccess: (run) => navigate(`/timetable/runs/${run.id}`),
  });
  const toggle = (id: string) => setChosen((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));

  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        start.mutate();
      }}
    >
      <p className="text-sm text-slate-700">
        It makes a proposal for you to look over; nothing on the timetable changes until you apply it.
        {pinned > 0 && ` ${pinned} pinned ${pinned === 1 ? 'lesson stays where it is' : 'lessons stay where they are'}.`}
      </p>
      <SelectInput
        label="Make it for"
        value={scope}
        onChange={(e) => {
          setScope(e.target.value as Scope);
          setChosen([]);
        }}
      >
        {SCOPES.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </SelectInput>
      {scope !== 'FULL' && (
        <>
          <fieldset className="max-h-56 space-y-1 overflow-y-auto rounded-md p-2 ring-1 ring-inset ring-slate-200">
            <legend className="sr-only">Which</legend>
            {choices.length === 0 && <p className="text-sm text-slate-600">None yet.</p>}
            {choices.map((c) => (
              <Checkbox key={c.id} label={c.name} checked={chosen.includes(c.id)} onChange={() => toggle(c.id)} />
            ))}
          </fieldset>
          <p className="text-xs text-slate-600">Everything else stays where it is, and is worked around.</p>
        </>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectInput label="How long to look" value={seconds} onChange={(e) => setSeconds(e.target.value)}>
          <option value="3">Quick (3 seconds)</option>
          <option value="8">Usual (8 seconds)</option>
          <option value="20">Thorough (20 seconds)</option>
          <option value="60">Longest (a minute)</option>
        </SelectInput>
        <TextInput
          label="Most periods a teacher teaches a day"
          type="number"
          min={1}
          max={16}
          value={perDay}
          onChange={(e) => setPerDay(e.target.value)}
          hint="More is allowed, but warned about"
        />
      </div>
      <ErrorNotice error={start.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" busy={start.isPending} disabled={scope !== 'FULL' && chosen.length === 0}>
          Generate
        </Button>
      </div>
    </form>
  );
}

export function RecentRuns({ timetableId }: { timetableId: string }) {
  const runs = useQuery({
    queryKey: ['timetable-runs', timetableId],
    queryFn: () => call(() => api.GET('/api/v1/timetables/{timetable_id}/runs', { params: { path: { timetable_id: timetableId } } })),
  });
  const list = runs.data?.data.slice(0, 5) ?? [];
  if (list.length === 0) return null;
  return (
    <Card title="Generated">
      <ul className="space-y-2 text-sm">
        {list.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-2">
            <Link to={`/timetable/runs/${r.id}`} className="font-medium text-brand-700 hover:underline">
              {formatDateTime(r.createdAt)}
            </Link>
            <span className="flex items-center gap-1.5 text-xs text-slate-600">
              {r.lessons != null && `${r.placed} of ${r.lessons}`}
              <Badge status={r.status} />
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ── Reviewing it ────────────────────────────────────────────────────────────

export function TimetableRunPage() {
  const { runId = '' } = useParams();
  const can = useCan();
  const run = useQuery({
    queryKey: ['timetable-run', runId],
    queryFn: () => call(() => api.GET('/api/v1/timetable-runs/{run_id}', { params: { path: { run_id: runId } } })),
    // Asked again each second while it is being made.
    refetchInterval: (query) => (query.state.data && WORKING.has(query.state.data.status) ? 1000 : false),
    retry: false,
  });
  const periodId = run.data?.academicPeriodId ?? '';
  const timetable = useQuery({
    queryKey: ['timetable', periodId],
    queryFn: () =>
      call(() => api.GET('/api/v1/timetables/{academic_period_id}', { params: { path: { academic_period_id: periodId } } })),
    enabled: Boolean(periodId),
  });
  const r = run.data;
  const t = timetable.data;

  return (
    <>
      <PageHeader
        title="Generated timetable"
        description={r ? `${scopeText(r, t)} · asked for by ${r.requestedByName}, ${formatDateTime(r.createdAt)}` : undefined}
        actions={
          <Link to="/timetable" className="rounded-md px-3.5 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">
            Back to the timetable
          </Link>
        }
      />
      {run.isPending && <Loading />}
      <ErrorNotice error={run.error ?? timetable.error} onRetry={() => run.refetch()} />
      {r && WORKING.has(r.status) && (
        <Card>
          <div className="flex items-center gap-3">
            <Badge status={r.status} />
            <p className="text-sm text-slate-700" role="status">
              Working on it. This page shows the proposal as soon as it is ready.
            </p>
          </div>
        </Card>
      )}
      {r?.status === 'FAILED' && <EmptyState title="It did not finish">{r.error ?? 'Try generating again.'}</EmptyState>}
      {r && r.metrics && t && <Review run={r} timetable={t} canApply={can('timetable.generate')} />}
    </>
  );
}

function scopeText(r: Run, t: Timetable | undefined): string {
  if (r.scope === 'FULL') return 'The whole term';
  const names = new Map<string, string>();
  for (const o of t?.offerings ?? []) {
    names.set(o.offeringId, o.courseName);
    for (const c of o.classGroups) names.set(c.id, c.name);
    for (const x of o.teachers) names.set(x.id, x.name);
  }
  const named = r.scopeIds.map((id) => names.get(id) ?? '…').join(', ');
  return `${SCOPES.find(([value]) => value === r.scope)?.[1] ?? r.scope}: ${named}`;
}

function Review({ run: r, timetable: t, canApply }: { run: Run; timetable: Timetable; canApply: boolean }) {
  const m = r.metrics!;
  const open = r.status === 'SUCCEEDED' || r.status === 'PARTIAL';
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <Badge status={r.status} />
          <p className="text-sm text-slate-800">
            <span className="font-semibold">
              {m.placed} of {m.lessons} lessons placed
            </span>
            {` in ${(m.durationMs / 1000).toFixed(1)} s.`}
            {open && r.replaces > 0 && ` Applying replaces the ${r.replaces} ${r.replaces === 1 ? 'lesson' : 'lessons'} there now.`}
            {open && ' Pinned lessons stay where they are.'}
          </p>
        </div>
        {r.status === 'APPLIED' && (
          <p className="mt-2 text-sm text-slate-700">
            Applied {formatDateTime(r.appliedAt)}, {r.appliesFrom ? `for lessons from ${formatDate(r.appliesFrom)}` : 'for the whole term'}.
          </p>
        )}
        {r.status === 'DISCARDED' && <p className="mt-2 text-sm text-slate-700">Discarded. The timetable was not changed.</p>}
      </Card>

      {r.unplaced.length > 0 && (
        <Card title={`Could not be placed (${r.unplaced.length})`}>
          <ul className="list-disc space-y-1 pl-5 text-sm text-red-800">
            {r.unplaced.map((u, i) => (
              <li key={i}>{u.message}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-600">After applying, place these by hand, or free a teacher or a room and generate again.</p>
        </Card>
      )}
      {r.warnings.length > 0 && <Warnings warnings={r.warnings} />}

      <ProposalGrid run={r} timetable={t} />
      {open && canApply && <ApplyOrDiscard run={r} timetable={t} />}
    </div>
  );
}

function Warnings({ warnings }: { warnings: Schemas['SoftWarning'][] }) {
  const [all, setAll] = useState(false);
  const shown = all ? warnings : warnings.slice(0, 8);
  return (
    <Card title={`To look at (${warnings.length})`}>
      <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900">
        {shown.map((w, i) => (
          <li key={i}>{w.message}</li>
        ))}
      </ul>
      {warnings.length > shown.length && (
        <button type="button" className="mt-2 text-sm font-semibold text-brand-700" onClick={() => setAll(true)}>
          Show all {warnings.length}
        </button>
      )}
    </Card>
  );
}

type Shown = {
  key: string;
  courseName: string;
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  who: string;
  room: string | null;
  kept: boolean;
};

function ProposalGrid({ run: r, timetable: t }: { run: Run; timetable: Timetable }) {
  const classes = unique(r.proposal.flatMap((p) => p.classGroups));
  const teachers = unique(r.proposal.flatMap((p) => p.teachers));
  const [kind, setKind] = useState<'class' | 'teacher'>('class');
  const [id, setId] = useState('');
  const choices = kind === 'class' ? classes : teachers;
  const chosen = choices.some((c) => c.id === id) ? id : (choices[0]?.id ?? '');
  const mine = (x: { classGroups: Named[]; teachers: Named[] }) =>
    kind === 'class' ? x.classGroups.some((c) => c.id === chosen) : x.teachers.some((p) => p.id === chosen);
  const who = (x: { classGroups: Named[]; teachers: Named[] }) => (kind === 'class' ? x.teachers : x.classGroups).map((p) => p.name).join(', ');

  // Until it is applied, what stays (pinned, or outside the run) shows beside it.
  const proposed = new Set([...r.proposal, ...r.unplaced].map((p) => p.offeringId));
  const lessons: Shown[] = [
    ...r.proposal.filter(mine).map((p, i) => ({
      key: `p${i}`,
      courseName: p.courseName,
      dayOfWeek: p.dayOfWeek,
      startTime: p.startTime,
      endTime: p.endTime,
      who: who(p),
      room: p.room?.name ?? null,
      kept: false,
    })),
    ...(r.status === 'APPLIED'
      ? []
      : t.entries
          .filter((e) => (e.isLocked || !proposed.has(e.offeringId)) && mine(e))
          .map((e) => ({
            key: e.id,
            courseName: e.courseName,
            dayOfWeek: e.dayOfWeek,
            startTime: e.startTime,
            endTime: e.endTime,
            who: who(e),
            room: e.room?.name ?? null,
            kept: true,
          }))),
  ];
  const slots = t.bellSchedule.slots;
  const days = [...new Set(slots.map((s) => s.dayOfWeek))].sort();

  if (r.proposal.length === 0) return <EmptyState title="Nothing was proposed">There was nothing left to place.</EmptyState>;
  return (
    <Card
      title="The proposal"
      actions={
        <div className="flex gap-2">
          <div className="w-32">
            <SelectInput label="Show by" hideLabel value={kind} onChange={(e) => setKind(e.target.value as 'class' | 'teacher')}>
              <option value="class">Class</option>
              <option value="teacher">Teacher</option>
            </SelectInput>
          </div>
          <div className="w-48">
            <SelectInput label={kind === 'class' ? 'Class' : 'Teacher'} hideLabel value={chosen} onChange={(e) => setId(e.target.value)}>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SelectInput>
          </div>
        </div>
      }
    >
      <div className="overflow-x-auto">
        <table className="min-w-full border-collapse text-sm" aria-label="Proposed week">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-600">
            <tr>
              <th className="px-3 py-2">Time</th>
              {days.map((d) => (
                <th key={d} className="px-3 py-2">
                  {dayName(d)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {bands(slots).map((band) => (
              <tr key={`${band.startTime}-${band.endTime}`}>
                <td className="whitespace-nowrap px-3 py-2 align-top text-xs tabular-nums text-slate-500">
                  {hhmm(band.startTime)}–{hhmm(band.endTime)}
                </td>
                {days.map((d) => {
                  const slot = slots.find((s) => s.dayOfWeek === d && s.startTime === band.startTime && s.endTime === band.endTime);
                  if (!slot) return <td key={d} className="bg-slate-50 px-3 py-2" />;
                  if (slot.slotType !== 'TEACHING') {
                    return (
                      <td key={d} className="bg-slate-50 px-3 py-2 text-xs text-slate-500">
                        {slot.label ?? slot.slotType}
                      </td>
                    );
                  }
                  const here = lessons.filter((l) => l.dayOfWeek === d && l.startTime <= slot.startTime && l.endTime >= slot.endTime);
                  return (
                    <td key={d} className="px-2 py-1.5 align-top">
                      <div className="space-y-1">
                        {here.map((l) => (
                          <div
                            key={l.key}
                            className={`rounded-md px-2 py-1 text-xs ring-1 ring-inset ${
                              l.kept ? 'bg-slate-50 ring-slate-200' : 'bg-brand-50 ring-brand-600/30'
                            }`}
                          >
                            <span className="font-semibold text-slate-900">
                              {l.courseName}
                              {l.kept ? ' · stays' : ''}
                            </span>
                            <span className="block text-slate-600">
                              {l.who}
                              {l.room ? ` · ${l.room}` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function ApplyOrDiscard({ run: r, timetable: t }: { run: Run; timetable: Timetable }) {
  const queryClient = useQueryClient();
  const [from, setFrom] = useState(localToday());
  const [done, setDone] = useState<string | null>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['timetable-run', r.id] });
    void queryClient.invalidateQueries({ queryKey: ['timetable', t.academicPeriodId] });
    void queryClient.invalidateQueries({ queryKey: ['timetable-runs', t.id] });
  };
  const apply = useMutation({
    mutationFn: () =>
      call(() => api.POST('/api/v1/timetable-runs/{run_id}/apply', { params: { path: { run_id: r.id } }, body: { appliesFrom: from || null } })),
    onSuccess: (out) => {
      setDone(
        `Applied: ${out.placed} lessons placed${out.replaced ? `, ${out.replaced} replaced` : ''}` +
          `${out.appliesFrom ? `, from ${formatDate(out.appliesFrom)}` : ''}.` +
          ' Publish the timetable when you are ready for teachers, pupils and parents to see it.',
      );
      refresh();
    },
  });
  const discard = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/timetable-runs/{run_id}/discard', { params: { path: { run_id: r.id } } })),
    onSuccess: refresh,
  });

  if (done) return <SuccessNotice>{done}</SuccessNotice>;
  return (
    <Card title="Apply it?">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          apply.mutate();
        }}
      >
        <div className="w-56">
          <TextInput
            label="Lessons change from"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            hint="Before the term starts, the whole term changes"
          />
        </div>
        <Button type="submit" busy={apply.isPending}>
          Apply to the timetable
        </Button>
        <Button variant="dangerGhost" busy={discard.isPending} onClick={() => discard.mutate()}>
          Discard it
        </Button>
      </form>
      <p className="mt-3 text-xs text-slate-600">
        Once the term has started, the lessons before that date stay as they were taught. If the timetable has changed since this was
        made, applying is refused: generate again.
      </p>
      <div className="mt-3">
        <ErrorNotice error={apply.error ?? discard.error} />
      </div>
    </Card>
  );
}
