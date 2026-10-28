import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, call } from '../api/client';
import { ApiError } from '../api/errors';
import { useCan, useMe, useRole } from '../auth/AuthProvider';
import { Badge, Card, EmptyState, ErrorNotice, Loading, PageHeader } from '../components/ui';
import { formatDate, formatTime, fullName, periodLabel } from '../lib/format';

export function HomePage() {
  const me = useMe();
  const role = useRole();

  return (
    <>
      <PageHeader title={me.greeting} description={roleIntro[role]} />
      {(role === 'ADMIN' || role === 'SUPERADMIN') && <AdminHome />}
      {role === 'TEACHER' && <TeacherHome />}
      {role === 'PARENT' && <ParentHome />}
      {role === 'STUDENT' && <StudentHome />}
    </>
  );
}

const roleIntro: Record<string, string> = {
  SUPERADMIN: 'Everything across the school, including how scores become grades.',
  ADMIN: 'Pupils, classes, the school year and report cards.',
  TEACHER: 'Your registers and your marks.',
  PARENT: 'Your children’s report cards and fees.',
  STUDENT: 'Your report cards and fees.',
};

// ── Administrators ──────────────────────────────────────────────────────────

function AdminHome() {
  const can = useCan();
  const current = useQuery({
    queryKey: ['academic-years', 'current'],
    queryFn: () => call(() => api.GET('/api/v1/academic-years/current')),
    retry: false,
  });

  const shortcuts = [
    { to: '/students', title: 'Pupils', text: 'Find a pupil, admit a new one, update a record.' },
    { to: '/classes', title: 'Classes', text: 'Who is in each class this year.' },
    { to: '/subjects', title: 'Subjects', text: 'What is taught each term, by whom, to whom.' },
    { to: '/academic', title: 'Years and terms', text: 'Levels, the current year, opening and closing terms.' },
    { to: '/report-cards', title: 'Report cards', text: 'Build, review and publish a class’s cards.' },
    { to: '/marking-schemes', title: 'Marking schemes', text: 'The parts a subject is marked in, and their weights.' },
    ...(can('timetable.read') ? [{ to: '/timetable', title: 'Timetable', text: 'The week, lesson by lesson, with no one in two places.' }] : []),
    ...(can('fees.read') ? [{ to: '/fees', title: 'Fees', text: 'Bills, payments and who owes what.' }] : []),
  ];

  return (
    <div className="space-y-6">
      <Card title="This academic year">
        {current.isPending && <Loading />}
        {current.error instanceof ApiError && current.error.status === 404 && (
          <p className="text-sm text-slate-700">
            No year is set as current yet.{' '}
            <Link to="/academic" className="font-semibold text-brand-700 underline">
              Set one in Years and terms
            </Link>
            .
          </p>
        )}
        {current.error && !(current.error instanceof ApiError && current.error.status === 404) && (
          <ErrorNotice error={current.error} onRetry={() => current.refetch()} />
        )}
        {current.data && (
          <p className="text-sm text-slate-700">
            <span className="text-lg font-semibold text-slate-900">{current.data.name}</span>
            <span className="ml-3">
              {formatDate(current.data.startDate)} – {formatDate(current.data.endDate)}
            </span>
          </p>
        )}
      </Card>

      <div className="grid gap-4 sm:grid-cols-2">
        {shortcuts.map((s) => (
          <Link
            key={s.to}
            to={s.to}
            className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200 transition hover:ring-brand-600"
          >
            <p className="font-semibold text-slate-900">{s.title}</p>
            <p className="mt-1 text-sm text-slate-600">{s.text}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}

// ── Teachers ────────────────────────────────────────────────────────────────

function TeacherHome() {
  const pending = useQuery({
    queryKey: ['class-sessions', { pending: true }],
    queryFn: () => call(() => api.GET('/api/v1/class-sessions', { params: { query: { pending: true } } })),
  });
  const teaching = useQuery({
    queryKey: ['me', 'teaching'],
    queryFn: () => call(() => api.GET('/api/v1/me/teaching')),
  });

  const subjectName = (offeringId: string) =>
    teaching.data?.data.find((s) => s.offeringId === offeringId)?.courseName ?? 'Lesson';

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card title="Registers to take" actions={<Link to="/lessons" className="text-sm font-semibold text-brand-700">All lessons</Link>}>
        {pending.isPending && <Loading />}
        <ErrorNotice error={pending.error} onRetry={() => pending.refetch()} />
        {pending.data && pending.data.data.length === 0 && (
          <EmptyState title="You are up to date">Every register has been taken.</EmptyState>
        )}
        <ul className="divide-y divide-slate-100">
          {pending.data?.data.slice(0, 8).map((lesson) => (
            <li key={lesson.id} className="flex items-center justify-between gap-3 py-2.5">
              <div>
                <p className="text-sm font-medium text-slate-900">{subjectName(lesson.courseOfferingId)}</p>
                <p className="text-xs text-slate-600">
                  {formatDate(lesson.sessionDate)} · {formatTime(lesson.startTime)}–{formatTime(lesson.endTime)}
                </p>
              </div>
              <Link to={`/lessons/${lesson.id}`} className="text-sm font-semibold text-brand-700">
                Take register
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="My subjects">
        {teaching.isPending && <Loading />}
        <ErrorNotice error={teaching.error} onRetry={() => teaching.refetch()} />
        {teaching.data && teaching.data.data.length === 0 && (
          <EmptyState title="No subjects yet">An administrator assigns you to the subjects you teach.</EmptyState>
        )}
        <ul className="divide-y divide-slate-100">
          {teaching.data?.data.map((s) => (
            <li key={s.offeringId} className="flex items-center justify-between gap-3 py-2.5">
              <div>
                <p className="text-sm font-medium text-slate-900">
                  {s.courseName} <span className="text-slate-500">({s.courseCode})</span>
                </p>
                <p className="text-xs text-slate-600">
                  {s.levelName} · {s.periodName} · {s.enrolled} pupils
                </p>
              </div>
              {s.canEnterMarks ? (
                <Link to={`/marks/${s.offeringId}`} className="text-sm font-semibold text-brand-700">
                  Marks
                </Link>
              ) : (
                <span className="text-xs text-slate-500">No marking scheme yet</span>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

// ── Parents ─────────────────────────────────────────────────────────────────

function ParentHome() {
  const children = useQuery({
    queryKey: ['me', 'children'],
    queryFn: () => call(() => api.GET('/api/v1/me/children')),
  });

  if (children.isPending) return <Loading />;
  if (children.error) return <ErrorNotice error={children.error} onRetry={() => children.refetch()} />;
  if (children.data.data.length === 0) {
    return (
      <EmptyState title="No children are linked to your account yet">
        The school office links your account to your child. Ask them if this looks wrong.
      </EmptyState>
    );
  }

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {children.data.data.map((child) => (
        <div key={child.ref} className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-lg font-semibold text-slate-900">{fullName(child)}</p>
              <p className="text-sm text-slate-600">
                {child.level.name} · {child.admissionNumber}
              </p>
            </div>
            <Badge status={child.status} />
          </div>
          <div className="mt-4 flex gap-5">
            <Link to={`/children/${child.ref}`} className="text-sm font-semibold text-brand-700">
              Report cards →
            </Link>
            <Link to={`/children/${child.ref}/fees`} className="text-sm font-semibold text-brand-700">
              Fees →
            </Link>
            <Link to={`/children/${child.ref}/timetable`} className="text-sm font-semibold text-brand-700">
              Timetable →
            </Link>
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Students ────────────────────────────────────────────────────────────────

function StudentHome() {
  const cards = useQuery({
    queryKey: ['me', 'report-cards'],
    queryFn: () => call(() => api.GET('/api/v1/me/report-cards')),
  });

  return (
    <Card title="Your latest report cards">
      {cards.isPending && <Loading />}
      <ErrorNotice error={cards.error} onRetry={() => cards.refetch()} />
      {cards.data && cards.data.data.length === 0 && (
        <EmptyState title="No report cards yet">They appear here once the school publishes them.</EmptyState>
      )}
      <ul className="divide-y divide-slate-100">
        {cards.data?.data.slice(0, 3).map((card) => (
          <li key={card.ref} className="flex items-center justify-between py-2.5">
            <span className="text-sm text-slate-800">
              {periodLabel(card.periodType)} report · published {formatDate(card.publishedAt)}
            </span>
            <Link to={`/my-report-cards/${card.ref}`} className="text-sm font-semibold text-brand-700">
              Open
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
