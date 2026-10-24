import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, call, type Schemas } from '../../api/client';
import { ApiError } from '../../api/errors';
import { Button, Card, EmptyState, ErrorNotice, Loading, PageHeader, SuccessNotice } from '../../components/ui';
import { formatDate, formatTime, fullName } from '../../lib/format';

type Mark = 'PRESENT' | 'ABSENT' | 'LATE' | 'EXCUSED';
interface Entry {
  status?: Mark;
  minutesLate?: string;
  excuseNote?: string;
}

const MARKS: Array<{ value: Mark; label: string; on: string }> = [
  { value: 'PRESENT', label: 'Present', on: 'bg-emerald-700 text-white ring-emerald-700' },
  { value: 'ABSENT', label: 'Absent', on: 'bg-red-700 text-white ring-red-700' },
  { value: 'LATE', label: 'Late', on: 'bg-amber-500 text-white ring-amber-500' },
  { value: 'EXCUSED', label: 'Excused', on: 'bg-sky-700 text-white ring-sky-700' },
];

function fromServer(entries: Schemas['RegisterEntryOut'][]): Record<string, Entry> {
  return Object.fromEntries(
    entries.map((e) => [
      e.studentId,
      {
        status: (e.status ?? undefined) as Mark | undefined,
        minutesLate: e.minutesLate ? String(e.minutesLate) : '',
        excuseNote: e.excuseNote ?? '',
      },
    ]),
  );
}

export function RegisterPage() {
  const { sessionId = '' } = useParams();
  const queryClient = useQueryClient();
  const register = useQuery({
    queryKey: ['register', sessionId],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/class-sessions/{session_id}/register', { params: { path: { session_id: sessionId } } }),
      ),
    retry: false,
  });
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [saved, setSaved] = useState<number | null>(null);

  useEffect(() => {
    if (register.data) setEntries(fromServer(register.data.entries));
  }, [register.data]);

  const unmarked = useMemo(
    () => register.data?.entries.filter((e) => !entries[e.studentId]?.status).length ?? 0,
    [register.data, entries],
  );

  const save = useMutation({
    mutationFn: () =>
      call(() =>
        api.PUT('/api/v1/class-sessions/{session_id}/register', {
          params: { path: { session_id: sessionId } },
          body: {
            marks: Object.entries(entries)
              .filter(([, e]) => e.status)
              .map(([studentId, e]) => ({
                studentId,
                status: e.status as Mark,
                minutesLate: e.status === 'LATE' && e.minutesLate ? Number(e.minutesLate) : null,
                excuseNote: e.status === 'EXCUSED' && e.excuseNote ? e.excuseNote : null,
              })),
          },
        }),
      ),
    onSuccess: (result) => {
      setSaved(result.recorded);
      void queryClient.invalidateQueries({ queryKey: ['class-sessions'] });
      void queryClient.invalidateQueries({ queryKey: ['register', sessionId] });
    },
  });

  function set(studentId: string, patch: Entry) {
    setSaved(null);
    setEntries((all) => ({ ...all, [studentId]: { ...all[studentId], ...patch } }));
  }

  if (register.isPending) return <Loading />;
  if (register.error instanceof ApiError && register.error.status === 404) {
    return (
      <EmptyState title="This lesson is not one of yours">
        Registers can only be taken for the subjects you teach.{' '}
        <Link to="/lessons" className="font-semibold text-brand-700 underline">Back to registers</Link>
      </EmptyState>
    );
  }
  if (register.error) return <ErrorNotice error={register.error} onRetry={() => register.refetch()} />;

  const { session, entries: roster } = register.data;
  const cancelled = session.status === 'CANCELLED';

  return (
    <>
      <Link to="/lessons" className="mb-4 inline-block text-sm font-semibold text-brand-700">← Registers</Link>
      <PageHeader
        title="Register"
        description={`${formatDate(session.sessionDate)} · ${formatTime(session.startTime)}–${formatTime(session.endTime)}${
          session.attendanceSubmittedAt ? ' · taken' : ''
        }`}
        actions={
          !cancelled && roster.length > 0 && (
            <Button
              variant="secondary"
              onClick={() =>
                roster.forEach((e) => {
                  if (!entries[e.studentId]?.status) set(e.studentId, { status: 'PRESENT' });
                })
              }
            >
              Mark everyone else present
            </Button>
          )
        }
      />

      {cancelled && (
        <div className="mb-4">
          <ErrorNotice error={new ApiError(409, { title: 'Lesson cancelled', detail: 'A cancelled lesson has no register.' })} />
        </div>
      )}

      <Card>
        {roster.length === 0 ? (
          <EmptyState title="Nobody is enrolled in this subject">Pupils appear once they are enrolled.</EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {roster.map((pupil) => {
              const entry = entries[pupil.studentId] ?? {};
              return (
                <li key={pupil.studentId} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-48 flex-1">
                    <p className="font-medium text-slate-900">{fullName(pupil)}</p>
                    <p className="text-xs text-slate-500">{pupil.admissionNumber}</p>
                  </div>
                  <fieldset className="flex flex-wrap gap-1.5" disabled={cancelled}>
                    <legend className="sr-only">Attendance for {fullName(pupil)}</legend>
                    {MARKS.map((mark) => {
                      const on = entry.status === mark.value;
                      return (
                        <button
                          key={mark.value}
                          type="button"
                          aria-pressed={on}
                          onClick={() => set(pupil.studentId, { status: mark.value })}
                          className={`rounded-md px-3 py-1.5 text-sm font-medium ring-1 ring-inset ${
                            on ? mark.on : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {mark.label}
                        </button>
                      );
                    })}
                  </fieldset>
                  {entry.status === 'LATE' && (
                    <label className="flex items-center gap-2 text-sm text-slate-700">
                      Minutes late
                      <input
                        type="number"
                        min={1}
                        max={600}
                        value={entry.minutesLate ?? ''}
                        onChange={(e) => set(pupil.studentId, { minutesLate: e.target.value })}
                        className="w-20 rounded-md border-0 px-2 py-1.5 text-sm ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-brand-600"
                      />
                    </label>
                  )}
                  {entry.status === 'EXCUSED' && (
                    <input
                      type="text"
                      placeholder="Reason (optional)"
                      maxLength={500}
                      aria-label={`Reason ${fullName(pupil)} is excused`}
                      value={entry.excuseNote ?? ''}
                      onChange={(e) => set(pupil.studentId, { excuseNote: e.target.value })}
                      className="w-56 rounded-md border-0 px-2 py-1.5 text-sm ring-1 ring-inset ring-slate-300 focus:ring-2 focus:ring-brand-600"
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {roster.length > 0 && !cancelled && (
        <div className="mt-4 flex flex-wrap items-center gap-4">
          <Button busy={save.isPending} disabled={unmarked === roster.length} onClick={() => save.mutate()}>
            Save register
          </Button>
          <span className="text-sm text-slate-600">
            {unmarked === 0 ? 'Everyone is marked.' : `${unmarked} of ${roster.length} not marked yet.`}
          </span>
        </div>
      )}
      <div className="mt-4 space-y-3">
        {saved !== null && <SuccessNotice>Register saved for {saved} pupils.</SuccessNotice>}
        <ErrorNotice error={save.error} />
      </div>
    </>
  );
}
