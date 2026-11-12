/**
 * The working timetable of a term, for the people who build it.
 *
 * A week grid, by class, teacher or room. An empty teaching period offers
 * "place a lesson"; a lesson opens to move, pin or remove it. Every change is
 * checked with the server as it is chosen, so what clashes is shown, in
 * words, before anything is written: the same teacher or room or class
 * somewhere else then, a teacher who cannot teach then, a room too small.
 * Soft problems (a teacher's "rather not", a subject twice in a day) warn.
 * "Generate" has the server propose the week (or part of it) for review.
 *
 * Teachers, pupils and parents see only what is published.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, call, type Schemas } from '../../../src/api/client';
import { ApiError } from '../../../src/api/errors';
import { useCan } from '../../../src/auth/AuthProvider';
import { Dialog } from '../../../src/components/Dialog';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Loading,
  PageHeader,
  SelectInput,
  SuccessNotice,
  TextInput,
} from '../../../src/components/ui';
import { formatDateTime } from '../../../src/lib/format';
import { TermFields, useTermChoice } from '../../../src/pages/fees/shared';
import { GenerateTimetable, RecentRuns } from './GeneratePages';
import { bands, dayName, hhmm, unique, useBellSchedules, useRooms } from '../../../src/pages/timetable/lookups';

type Timetable = Schemas['TimetableOut'];
type Entry = Schemas['EntryOut'];
type Slot = Schemas['SlotOut'];
type Check = Schemas['ValidationOut'];
type View = { kind: 'class' | 'teacher' | 'room'; id: string };

function useTimetable(periodId: string) {
  return useQuery({
    queryKey: ['timetable', periodId],
    queryFn: () =>
      call(() => api.GET('/api/v1/timetables/{academic_period_id}', { params: { path: { academic_period_id: periodId } } })),
    enabled: Boolean(periodId),
    retry: false,
  });
}

export function TimetablePage() {
  const can = useCan();
  const choice = useTermChoice();
  const timetable = useTimetable(choice.periodId);
  const notStarted = timetable.error instanceof ApiError && timetable.error.status === 404;

  return (
    <>
      <PageHeader
        title="Timetable"
        description="The week, lesson by lesson. Nobody is put in two places at once: the server refuses it, and says why."
        actions={
          <>
            <Link to="/bell-schedules" className="rounded-md px-3.5 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">
              Bell schedules
            </Link>
            {can('rooms.manage') && (
              <Link to="/rooms" className="rounded-md px-3.5 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">
                Rooms
              </Link>
            )}
          </>
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <TermFields choice={choice} />
      </div>
      <ErrorNotice error={choice.error} />
      {(choice.loading || (timetable.isPending && Boolean(choice.periodId))) && <Loading />}
      {notStarted && choice.period && <StartTimetable period={choice.period} />}
      {!notStarted && <ErrorNotice error={timetable.error} onRetry={() => timetable.refetch()} />}
      {timetable.data && <Board timetable={timetable.data} />}
    </>
  );
}

function StartTimetable({ period }: { period: Schemas['AcademicPeriodOut'] }) {
  const queryClient = useQueryClient();
  const schedules = useBellSchedules(period.levelId);
  const [scheduleId, setScheduleId] = useState('');
  const chosen = scheduleId || schedules.data?.data.find((s) => s.isDefault)?.id || '';
  const start = useMutation({
    mutationFn: () =>
      call(() => api.POST('/api/v1/timetables', { body: { academicPeriodId: period.id, bellScheduleId: chosen || null } })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['timetable', period.id] }),
  });
  if (schedules.isPending) return <Loading />;
  if (schedules.data && schedules.data.data.length === 0) {
    return (
      <EmptyState title="This level has no bell schedule yet">
        <Link to="/bell-schedules" className="font-semibold text-brand-700 underline">
          Set out its school day first
        </Link>
      </EmptyState>
    );
  }
  return (
    <Card title={`Start the timetable for ${period.name}`}>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          start.mutate();
        }}
      >
        <div className="w-64">
          <SelectInput label="On the bell schedule" value={chosen} onChange={(e) => setScheduleId(e.target.value)}>
            {schedules.data?.data.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.isDefault ? ' (default)' : ''}
              </option>
            ))}
          </SelectInput>
        </div>
        <Button type="submit" busy={start.isPending} disabled={!chosen}>
          Start the timetable
        </Button>
      </form>
      <div className="mt-3">
        <ErrorNotice error={start.error} />
      </div>
    </Card>
  );
}

function Board({ timetable: t }: { timetable: Timetable }) {
  const can = useCan();
  const rooms = useRooms();
  const classes = unique(t.offerings.flatMap((o) => o.classGroups));
  const teachers = unique(t.offerings.flatMap((o) => o.teachers));
  const [view, setView] = useState<View>({ kind: 'class', id: classes[0]?.id ?? '' });
  const [placing, setPlacing] = useState<Slot | null>(null);
  const [open, setOpen] = useState<Entry | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const edit = can('timetable.edit');

  const shown = t.entries.filter((e) =>
    view.kind === 'class'
      ? e.classGroups.some((c) => c.id === view.id)
      : view.kind === 'teacher'
        ? e.teachers.some((x) => x.id === view.id)
        : e.room?.id === view.id,
  );
  const days = [...new Set(t.bellSchedule.slots.map((s) => s.dayOfWeek))].sort();
  const toPlace = t.offerings.filter(
    (o) => o.placed < o.periodsPerWeek && (view.kind !== 'class' || o.classGroups.some((c) => c.id === view.id)),
  );
  const choices =
    view.kind === 'class' ? classes : view.kind === 'teacher' ? teachers : (rooms.data?.data ?? []).map((r) => ({ id: r.id, name: `${r.code} ${r.name}` }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-40">
            <SelectInput
              label="Show by"
              value={view.kind}
              onChange={(e) => {
                const kind = e.target.value as View['kind'];
                const first = kind === 'class' ? classes[0] : kind === 'teacher' ? teachers[0] : rooms.data?.data[0];
                setView({ kind, id: first?.id ?? '' });
              }}
            >
              <option value="class">Class</option>
              <option value="teacher">Teacher</option>
              <option value="room">Room</option>
            </SelectInput>
          </div>
          <div className="w-56">
            <SelectInput label={view.kind === 'class' ? 'Class' : view.kind === 'teacher' ? 'Teacher' : 'Room'} value={view.id} onChange={(e) => setView({ ...view, id: e.target.value })}>
              {choices.length === 0 && <option value="">None yet</option>}
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SelectInput>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <p className="text-sm text-slate-600">
            {t.currentVersion ? `Version ${t.currentVersion} published ${formatDateTime(t.publishedAt)}` : 'Not published yet'}
            {t.hasUnpublishedChanges && t.currentVersion ? ' · ' : ''}
            {t.hasUnpublishedChanges && t.currentVersion > 0 && <Badge status="PENDING">Changes not yet published</Badge>}
          </p>
          {can('timetable.generate') && t.offerings.length > 0 && (
            <Button variant="secondary" onClick={() => setGenerating(true)}>
              Generate
            </Button>
          )}
          {can('timetable.publish') && (
            <Button onClick={() => setPublishing(true)} disabled={t.entries.length === 0 || (t.currentVersion > 0 && !t.hasUnpublishedChanges)}>
              Publish
            </Button>
          )}
        </div>
      </div>
      {notice && <SuccessNotice>{notice}</SuccessNotice>}

      <div className="grid gap-4 lg:grid-cols-[1fr_16rem]">
        <div className="overflow-x-auto rounded-lg bg-white shadow-sm ring-1 ring-slate-200">
          <table className="min-w-full border-collapse text-sm" aria-label="Week">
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
              {bands(t.bellSchedule.slots).map((band) => (
                <tr key={`${band.startTime}-${band.endTime}`}>
                  <td className="whitespace-nowrap px-3 py-2 align-top text-xs tabular-nums text-slate-500">
                    {hhmm(band.startTime)}–{hhmm(band.endTime)}
                  </td>
                  {days.map((d) => {
                    const slot = t.bellSchedule.slots.find((s) => s.dayOfWeek === d && s.startTime === band.startTime && s.endTime === band.endTime);
                    if (!slot) return <td key={d} className="bg-slate-50 px-3 py-2" />;
                    if (slot.slotType !== 'TEACHING') {
                      return (
                        <td key={d} className="bg-slate-50 px-3 py-2 text-xs text-slate-500">
                          {slot.label ?? slot.slotType}
                        </td>
                      );
                    }
                    const here = shown.filter((e) => e.dayOfWeek === d && e.startTime <= slot.startTime && e.endTime >= slot.endTime);
                    return (
                      <td key={d} className="px-2 py-1.5 align-top">
                        <div className="space-y-1">
                          {here.map((e) => (
                            <button
                              key={e.id}
                              type="button"
                              onClick={() => setOpen(e)}
                              className={`block w-full rounded-md px-2 py-1 text-left text-xs ring-1 ring-inset ${
                                e.startTime === slot.startTime ? 'bg-brand-50 ring-brand-600/30' : 'bg-brand-50/50 ring-brand-600/10'
                              }`}
                            >
                              <span className="font-semibold text-slate-900">
                                {e.courseName}
                                {e.isLocked ? ' · pinned' : ''}
                              </span>
                              <span className="block text-slate-600">
                                {view.kind === 'class' ? e.teachers.map((x) => x.name).join(', ') : e.classGroups.map((c) => c.name).join(', ')}
                                {e.room ? ` · ${e.room.name}` : ''}
                              </span>
                            </button>
                          ))}
                          {edit && here.length === 0 && (
                            <button
                              type="button"
                              onClick={() => setPlacing(slot)}
                              className="w-full rounded-md px-2 py-1 text-left text-xs text-slate-400 hover:bg-slate-50 hover:text-brand-700"
                              aria-label={`Place a lesson on ${dayName(d)} at ${hhmm(slot.startTime)}`}
                            >
                              +
                            </button>
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="space-y-4">
          <Card title="Still to place">
            {toPlace.length === 0 ? (
              <p className="text-sm text-slate-600">Every subject here has all its periods.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {toPlace.map((o) => (
                  <li key={o.offeringId}>
                    <p className="font-medium text-slate-900">{o.courseName}</p>
                    <p className="text-xs text-slate-600">
                      {o.classGroups.map((c) => c.name).join(', ') || 'No class set'} · {o.placed} of {o.periodsPerWeek} periods
                      {o.sessionLength > 1 ? `, in ${o.sessionLength}s` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {can('timetable.generate') && <RecentRuns timetableId={t.id} />}
        </div>
      </div>

      <Dialog open={generating} title="Generate the timetable" onClose={() => setGenerating(false)}>
        {generating && <GenerateTimetable timetable={t} onClose={() => setGenerating(false)} />}
      </Dialog>

      <Dialog open={placing !== null} title={placing ? `Place a lesson: ${dayName(placing.dayOfWeek)} ${hhmm(placing.startTime)}` : 'Place a lesson'} onClose={() => setPlacing(null)}>
        {placing && (
          <PlaceLesson
            timetable={t}
            slot={placing}
            offerings={view.kind === 'class' ? t.offerings.filter((o) => o.classGroups.some((c) => c.id === view.id)) : t.offerings}
            onDone={(message) => {
              setPlacing(null);
              setNotice(message);
            }}
          />
        )}
      </Dialog>
      <Dialog open={open !== null} title={open ? `${open.courseName}: ${dayName(open.dayOfWeek)} ${hhmm(open.startTime)}` : 'Lesson'} onClose={() => setOpen(null)}>
        {open && (
          <LessonDetail
            timetable={t}
            entry={open}
            editable={edit}
            onDone={(message) => {
              setOpen(null);
              setNotice(message);
            }}
          />
        )}
      </Dialog>
      <Dialog open={publishing} title="Publish the timetable?" onClose={() => setPublishing(false)}>
        {publishing && (
          <PublishTimetable
            timetable={t}
            onDone={(message) => {
              setPublishing(false);
              setNotice(message);
            }}
          />
        )}
      </Dialog>
    </div>
  );
}

/** The server's answer to "would it fit there?", asked as the choice changes. */
function useCheck(timetableId: string, body: Schemas['PlaceEntry'] | null) {
  return useQuery({
    queryKey: ['timetable-check', timetableId, body],
    queryFn: () =>
      call(() => api.POST('/api/v1/timetables/{timetable_id}/entries/validate', { params: { path: { timetable_id: timetableId } }, body: body! })),
    enabled: body !== null,
    retry: false,
  });
}

function Verdict({ check }: { check: { isFetching: boolean; data?: Check; error: unknown } }) {
  if (check.isFetching && !check.data) return <p className="text-sm text-slate-500">Checking…</p>;
  if (check.error) return <ErrorNotice error={check.error} />;
  if (!check.data) return null;
  return (
    <div className="space-y-2" aria-live="polite">
      {check.data.ok && <p className="text-sm font-medium text-emerald-800">It fits.</p>}
      {check.data.conflicts.length > 0 && (
        <ul role="alert" className="list-disc space-y-0.5 rounded-md bg-red-50 p-3 pl-7 text-sm text-red-800 ring-1 ring-inset ring-red-200">
          {check.data.conflicts.map((c, i) => (
            <li key={i}>{c.message}</li>
          ))}
        </ul>
      )}
      {check.data.warnings.length > 0 && (
        <ul className="list-disc space-y-0.5 rounded-md bg-amber-50 p-3 pl-7 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
          {check.data.warnings.map((w, i) => (
            <li key={i}>{w.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RoomField({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const rooms = useRooms();
  return (
    <SelectInput label="Room" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">No room</option>
      {rooms.data?.data.map((r) => (
        <option key={r.id} value={r.id}>
          {r.code} {r.name} ({r.capacity})
        </option>
      ))}
    </SelectInput>
  );
}

function PlaceLesson({
  timetable: t,
  slot,
  offerings,
  onDone,
}: {
  timetable: Timetable;
  slot: Slot;
  offerings: Schemas['OfferingToPlace'][];
  onDone: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [offeringId, setOfferingId] = useState('');
  const [roomId, setRoomId] = useState('');
  const offering = offerings.find((o) => o.offeringId === offeringId);
  const body = offeringId ? { courseOfferingId: offeringId, startSlotId: slot.id, roomId: roomId || null } : null;
  const check = useCheck(t.id, body);
  const place = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/timetables/{timetable_id}/entries', { params: { path: { timetable_id: t.id } }, body: body! })),
    onSuccess: (placed) => {
      void queryClient.invalidateQueries({ queryKey: ['timetable', t.academicPeriodId] });
      onDone(
        `${placed.entry.courseName} placed on ${dayName(placed.entry.dayOfWeek)} at ${hhmm(placed.entry.startTime)}.` +
          (placed.warnings.length ? ` Note: ${placed.warnings.map((w) => w.message).join(' ')}` : ''),
      );
    },
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        place.mutate();
      }}
    >
      <SelectInput
        label="Subject"
        value={offeringId}
        onChange={(e) => {
          setOfferingId(e.target.value);
          const chosen = offerings.find((o) => o.offeringId === e.target.value);
          if (chosen?.preferredRoomId) setRoomId(chosen.preferredRoomId);
        }}
      >
        <option value="">Choose…</option>
        {offerings.map((o) => (
          <option key={o.offeringId} value={o.offeringId}>
            {o.courseName} · {o.classGroups.map((c) => c.name).join(', ') || 'no class'} · {o.placed} of {o.periodsPerWeek}
          </option>
        ))}
      </SelectInput>
      {offering && offering.sessionLength > 1 && (
        <p className="text-xs text-slate-600">A {offering.sessionLength}-period lesson: it runs on from here.</p>
      )}
      <RoomField value={roomId} onChange={setRoomId} />
      <Verdict check={check} />
      <ErrorNotice error={place.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => onDone('')}>
          Cancel
        </Button>
        <Button type="submit" busy={place.isPending} disabled={!check.data?.ok}>
          Place it
        </Button>
      </div>
    </form>
  );
}

function LessonDetail({
  timetable: t,
  entry: e,
  editable,
  onDone,
}: {
  timetable: Timetable;
  entry: Entry;
  editable: boolean;
  onDone: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [day, setDay] = useState(e.dayOfWeek);
  const daySlots = t.bellSchedule.slots.filter((s) => s.dayOfWeek === day && s.slotType === 'TEACHING');
  const [slotId, setSlotId] = useState(e.bellSlotId ?? '');
  const [roomId, setRoomId] = useState(e.room?.id ?? '');
  const startSlot = daySlots.find((s) => s.id === slotId) ? slotId : (daySlots[0]?.id ?? '');
  const changed = startSlot !== e.bellSlotId || (roomId || null) !== (e.room?.id ?? null);
  const check = useCheck(
    t.id,
    editable && changed && startSlot ? { courseOfferingId: e.offeringId, startSlotId: startSlot, roomId: roomId || null, exceptEntryId: e.id } : null,
  );
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['timetable', t.academicPeriodId] });
  const path = { params: { path: { timetable_id: t.id, entry_id: e.id } } };
  const move = useMutation({
    mutationFn: () =>
      call(() =>
        api.PATCH('/api/v1/timetables/{timetable_id}/entries/{entry_id}', {
          ...path,
          body: { startSlotId: startSlot, roomId: roomId || null, clearRoom: !roomId, version: e.version },
        }),
      ),
    onSuccess: (moved) => {
      refresh();
      onDone(`${moved.entry.courseName} moved to ${dayName(moved.entry.dayOfWeek)} at ${hhmm(moved.entry.startTime)}.`);
    },
  });
  const pin = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/timetables/{timetable_id}/entries/{entry_id}/lock', { ...path, body: { locked: !e.isLocked } })),
    onSuccess: () => {
      refresh();
      onDone(e.isLocked ? `${e.courseName} is no longer pinned.` : `${e.courseName} is pinned: regenerating will not move it.`);
    },
  });
  const remove = useMutation({
    mutationFn: () => call(() => api.DELETE('/api/v1/timetables/{timetable_id}/entries/{entry_id}', path)),
    onSuccess: () => {
      refresh();
      onDone(`${e.courseName} on ${dayName(e.dayOfWeek)} at ${hhmm(e.startTime)} is taken off the timetable.`);
    },
  });

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-[7rem_1fr] gap-y-1 text-sm">
        <dt className="text-slate-500">When</dt>
        <dd>
          {dayName(e.dayOfWeek)} {hhmm(e.startTime)}–{hhmm(e.endTime)}
        </dd>
        <dt className="text-slate-500">Class</dt>
        <dd>{e.classGroups.map((c) => c.name).join(', ') || '—'}</dd>
        <dt className="text-slate-500">Teacher</dt>
        <dd>{e.teachers.map((x) => x.name).join(', ') || '—'}</dd>
        <dt className="text-slate-500">Room</dt>
        <dd>{e.room?.name ?? '—'}</dd>
      </dl>
      {editable && (
        <>
          <fieldset className="space-y-3 border-t border-slate-200 pt-3">
            <legend className="text-sm font-semibold text-slate-900">Move it</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <SelectInput label="Day" value={String(day)} onChange={(x) => setDay(Number(x.target.value))}>
                {[...new Set(t.bellSchedule.slots.map((s) => s.dayOfWeek))].sort().map((d) => (
                  <option key={d} value={d}>
                    {dayName(d)}
                  </option>
                ))}
              </SelectInput>
              <SelectInput label="Period" value={startSlot} onChange={(x) => setSlotId(x.target.value)}>
                {daySlots.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label ?? hhmm(s.startTime)} ({hhmm(s.startTime)})
                  </option>
                ))}
              </SelectInput>
            </div>
            <RoomField value={roomId} onChange={setRoomId} />
            {changed && <Verdict check={check} />}
            <ErrorNotice error={move.error} />
            <Button busy={move.isPending} disabled={!changed || !check.data?.ok} onClick={() => move.mutate()}>
              Move it
            </Button>
          </fieldset>
          <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 pt-3">
            <Button variant="secondary" busy={pin.isPending} onClick={() => pin.mutate()}>
              {e.isLocked ? 'Unpin' : 'Pin it here'}
            </Button>
            <Button variant="dangerGhost" busy={remove.isPending} disabled={e.isLocked} onClick={() => remove.mutate()}>
              Take it off
            </Button>
          </div>
          <ErrorNotice error={pin.error ?? remove.error} />
        </>
      )}
    </div>
  );
}

function PublishTimetable({ timetable: t, onDone }: { timetable: Timetable; onDone: (message: string) => void }) {
  const queryClient = useQueryClient();
  const [summary, setSummary] = useState('');
  const publish = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/timetables/{timetable_id}/publish', {
          params: { path: { timetable_id: t.id } },
          body: { changeSummary: summary.trim() || null },
        }),
      ),
    onSuccess: (v) => {
      void queryClient.invalidateQueries({ queryKey: ['timetable', t.academicPeriodId] });
      onDone(`Version ${v.version} published: ${v.lessons} lessons. Teachers, pupils and parents now see it.`);
    },
  });
  const unplaced = t.offerings.filter((o) => o.placed < o.periodsPerWeek).length;
  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        publish.mutate();
      }}
    >
      <p className="text-sm text-slate-700">
        Teachers, pupils and parents will see this timetable as it stands now. Later changes wait for the next version.
        {unplaced > 0 && ` ${unplaced} subjects do not have all their periods yet.`}
      </p>
      <TextInput label="What changed (optional)" value={summary} onChange={(e) => setSummary(e.target.value)} />
      <ErrorNotice error={publish.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => onDone('')}>
          Cancel
        </Button>
        <Button type="submit" busy={publish.isPending}>
          Publish
        </Button>
      </div>
    </form>
  );
}
