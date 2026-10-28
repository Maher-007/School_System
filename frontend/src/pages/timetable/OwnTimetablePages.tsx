/**
 * The published timetable, for the people who live by it: a teacher their
 * lessons, a pupil theirs, a parent their child's. Only what has been
 * published shows; the office's drafts never do.
 */

import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { api, call, type Schemas } from '../../api/client';
import { ApiError } from '../../api/errors';
import { useRole } from '../../auth/AuthProvider';
import { EmptyState, ErrorNotice, Loading, PageHeader } from '../../components/ui';
import { formatDate } from '../../lib/format';
import { bands, dayName, hhmm, WEEKDAYS } from './lookups';

type Own = Schemas['OwnTimetableOut'];

export function MyTimetablePage() {
  const role = useRole();
  const mine = useQuery({ queryKey: ['timetable', 'me'], queryFn: () => call(() => api.GET('/api/v1/timetables/me')) });
  return (
    <WeekScreen
      title="My timetable"
      query={mine}
      teacher={role === 'TEACHER'}
      extra={
        role === 'TEACHER' && (
          <Link to="/my-availability" className="text-sm font-semibold text-brand-700">
            Times I cannot teach
          </Link>
        )
      }
    />
  );
}

export function ChildTimetablePage() {
  const { childRef = '' } = useParams();
  const timetable = useQuery({
    queryKey: ['timetable', 'child', childRef],
    queryFn: () =>
      call(() => api.GET('/api/v1/timetables/me/children/{student_ref}', { params: { path: { student_ref: childRef } } })),
    retry: false,
  });
  const children = useQuery({ queryKey: ['me', 'children'], queryFn: () => call(() => api.GET('/api/v1/me/children')) });
  const child = children.data?.data.find((c) => c.ref === childRef);
  return (
    <WeekScreen
      title={child ? `Timetable · ${child.firstName} ${child.lastName}` : 'Timetable'}
      query={timetable}
      teacher={false}
      extra={
        <Link to={`/children/${childRef}`} className="text-sm font-semibold text-brand-700">
          Report cards
        </Link>
      }
    />
  );
}

function WeekScreen({
  title,
  query,
  teacher,
  extra,
}: {
  title: string;
  query: { isPending: boolean; error: unknown; data?: Own; refetch: () => unknown };
  teacher: boolean;
  extra?: ReactNode;
}) {
  const t = query.data;
  return (
    <>
      <PageHeader
        title={title}
        description={t?.periodName ? `${t.periodName} · version ${t.version}, published ${formatDate(t.publishedAt)}` : undefined}
        actions={extra}
      />
      {query.isPending && <Loading />}
      {query.error instanceof ApiError && query.error.status === 404 ? (
        <EmptyState title="That pupil could not be found" />
      ) : (
        <ErrorNotice error={query.error} onRetry={() => query.refetch()} />
      )}
      {t && t.lessons.length === 0 && (
        <EmptyState title="No timetable yet">It appears here once the school publishes it.</EmptyState>
      )}
      {t && t.lessons.length > 0 && <WeekGrid lessons={t.lessons} teacher={teacher} />}
    </>
  );
}

export function WeekGrid({ lessons, teacher }: { lessons: Schemas['Lesson'][]; teacher: boolean }) {
  const days = [...new Set([...WEEKDAYS, ...lessons.map((l) => l.dayOfWeek)])].sort();
  return (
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
          {bands(lessons).map((band) => (
            <tr key={`${band.startTime}-${band.endTime}`}>
              <td className="whitespace-nowrap px-3 py-2 align-top text-xs tabular-nums text-slate-500">
                {hhmm(band.startTime)}–{hhmm(band.endTime)}
              </td>
              {days.map((d) => {
                const here = lessons.filter((l) => l.dayOfWeek === d && l.startTime === band.startTime && l.endTime === band.endTime);
                return (
                  <td key={d} className="px-2 py-1.5 align-top">
                    {here.map((l, i) => (
                      <div key={i} className="rounded-md bg-brand-50 px-2 py-1 text-xs ring-1 ring-inset ring-brand-600/20">
                        <span className="font-semibold text-slate-900">{l.courseName}</span>
                        <span className="block text-slate-600">
                          {teacher ? l.classGroups.join(', ') : l.teachers.join(', ')}
                          {l.room ? ` · ${l.room}` : ''}
                        </span>
                      </div>
                    ))}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
