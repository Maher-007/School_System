import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, call } from '../../api/client';
import { ApiError } from '../../api/errors';
import { Badge, Button, Card, EmptyState, ErrorNotice, Loading, PageHeader, SelectInput, Table, TextInput, td, th } from '../../components/ui';
import { formatDate, formatTime } from '../../lib/format';

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function LessonsPage() {
  const [pendingOnly, setPendingOnly] = useState(true);
  const [creating, setCreating] = useState(false);

  const teaching = useQuery({
    queryKey: ['me', 'teaching'],
    queryFn: () => call(() => api.GET('/api/v1/me/teaching')),
  });
  const lessons = useQuery({
    queryKey: ['class-sessions', { pending: pendingOnly }],
    queryFn: () =>
      call(() => api.GET('/api/v1/class-sessions', { params: { query: { pending: pendingOnly } } })),
  });

  const subjectName = (offeringId: string) => {
    const s = teaching.data?.data.find((t) => t.offeringId === offeringId);
    return s ? `${s.courseName} · ${s.levelName}` : '—';
  };

  return (
    <>
      <PageHeader
        title="Registers"
        description="Your lessons come from the published timetable. Each register is waiting once its lesson has started."
        actions={<Button onClick={() => setCreating((open) => !open)}>{creating ? 'Close' : 'New lesson'}</Button>}
      />

      {creating && teaching.data && (
        <NewLesson subjects={teaching.data.data} onDone={() => setCreating(false)} />
      )}

      <Card
        title={pendingOnly ? 'Still to take' : 'All lessons'}
        actions={
          <Button variant="ghost" onClick={() => setPendingOnly((p) => !p)}>
            {pendingOnly ? 'Show all lessons' : 'Show only those still to take'}
          </Button>
        }
      >
        {lessons.isPending && <Loading />}
        <ErrorNotice error={lessons.error} onRetry={() => lessons.refetch()} />
        {lessons.data && lessons.data.data.length === 0 && (
          <EmptyState title={pendingOnly ? 'Every register is taken' : 'No lessons yet'}>
            {pendingOnly ? 'Nothing is waiting for you.' : 'Lessons appear here once the timetable is published. Add one for a make-up lesson.'}
          </EmptyState>
        )}
        {lessons.data && lessons.data.data.length > 0 && (
          <Table
            head={
              <tr>
                <th className={th}>Date</th>
                <th className={th}>Time</th>
                <th className={th}>Subject</th>
                <th className={th}>Register</th>
                <th className={th} />
              </tr>
            }
          >
            {lessons.data.data.map((lesson) => (
              <tr key={lesson.id}>
                <td className={td}>{formatDate(lesson.sessionDate)}</td>
                <td className={`${td} whitespace-nowrap`}>
                  {formatTime(lesson.startTime)}–{formatTime(lesson.endTime)}
                </td>
                <td className={td}>{subjectName(lesson.courseOfferingId)}</td>
                <td className={td}>
                  {lesson.status === 'CANCELLED' ? (
                    <Badge status="CANCELLED" />
                  ) : lesson.attendanceSubmittedAt ? (
                    <Badge status="ACTIVE">Taken</Badge>
                  ) : (
                    <Badge status="SUBMITTED">To take</Badge>
                  )}
                </td>
                <td className={`${td} text-right`}>
                  <Link to={`/lessons/${lesson.id}`} className="text-sm font-semibold text-brand-700">
                    {lesson.attendanceSubmittedAt ? 'Open' : 'Take register'}
                  </Link>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

function NewLesson({
  subjects,
  onDone,
}: {
  subjects: Array<{ offeringId: string; courseName: string; levelName: string; periodName: string }>;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [offeringId, setOfferingId] = useState(subjects[0]?.offeringId ?? '');
  const [date, setDate] = useState(today());
  const [start, setStart] = useState('08:00');
  const [end, setEnd] = useState('08:40');

  const create = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/class-sessions', {
          body: { courseOfferingId: offeringId, sessionDate: date, startTime: start, endTime: end },
        }),
      ),
    onSuccess: (lesson) => {
      void queryClient.invalidateQueries({ queryKey: ['class-sessions'] });
      onDone();
      navigate(`/lessons/${lesson.id}`);
    },
  });

  if (subjects.length === 0) {
    return (
      <Card className="mb-6">
        <EmptyState title="You have no subjects yet">An administrator assigns you to the subjects you teach.</EmptyState>
      </Card>
    );
  }

  const error = create.error instanceof ApiError ? create.error : null;
  return (
    <Card title="New lesson" className="mb-6">
      <form
        className="grid gap-4 sm:grid-cols-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <div className="sm:col-span-4">
          <SelectInput label="Subject" value={offeringId} onChange={(e) => setOfferingId(e.target.value)}>
            {subjects.map((s) => (
              <option key={s.offeringId} value={s.offeringId}>
                {s.courseName} · {s.levelName} · {s.periodName}
              </option>
            ))}
          </SelectInput>
        </div>
        <TextInput label="Date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} error={error?.fieldError('sessionDate')} />
        <TextInput label="Starts" type="time" required value={start} onChange={(e) => setStart(e.target.value)} error={error?.fieldError('startTime')} />
        <TextInput label="Ends" type="time" required value={end} onChange={(e) => setEnd(e.target.value)} error={error?.fieldError('endTime')} />
        <div className="flex items-end">
          <Button type="submit" busy={create.isPending} className="w-full">
            Create and take register
          </Button>
        </div>
        {create.error && (
          <div className="sm:col-span-4">
            <ErrorNotice error={create.error} shownFields={['sessionDate', 'startTime', 'endTime']} />
          </div>
        )}
      </form>
    </Card>
  );
}
