import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, call } from '../../api/client';
import { ApiError } from '../../api/errors';
import { Card, EmptyState, ErrorNotice, Loading, PageHeader, SelectInput, Table, td, th } from '../../components/ui';
import { formatDate, fullName } from '../../lib/format';

export function useYears() {
  return useQuery({ queryKey: ['academic-years'], queryFn: () => call(() => api.GET('/api/v1/academic-years')) });
}

export function ClassesPage() {
  const years = useYears();
  const levels = useQuery({ queryKey: ['levels'], queryFn: () => call(() => api.GET('/api/v1/levels')) });
  const [yearId, setYearId] = useState('');
  const shownYearId = yearId || years.data?.data.find((y) => y.isCurrent)?.id || years.data?.data[0]?.id || '';

  const classes = useQuery({
    queryKey: ['class-groups', shownYearId],
    queryFn: () =>
      call(() => api.GET('/api/v1/class-groups', { params: { query: { academicYearId: shownYearId } } })),
    enabled: Boolean(shownYearId),
  });
  const levelName = (id: string) => levels.data?.data.find((l) => l.id === id)?.name ?? '—';

  return (
    <>
      <PageHeader title="Classes" description="Each class and who is in it this year." />
      <Card>
        {years.data && years.data.data.length > 0 && (
          <div className="mb-4 max-w-xs">
            <SelectInput label="Year" value={shownYearId} onChange={(e) => setYearId(e.target.value)}>
              {years.data.data.map((y) => (
                <option key={y.id} value={y.id}>
                  {y.name}
                  {y.isCurrent ? ' (current)' : ''}
                </option>
              ))}
            </SelectInput>
          </div>
        )}
        {(years.isPending || (classes.isPending && shownYearId)) && <Loading />}
        <ErrorNotice error={years.error ?? classes.error} />
        {years.data && years.data.data.length === 0 && <EmptyState title="No academic years yet" />}
        {classes.data && classes.data.data.length === 0 && <EmptyState title="No classes in this year yet" />}
        {classes.data && classes.data.data.length > 0 && (
          <Table
            head={
              <tr>
                <th className={th}>Code</th>
                <th className={th}>Class</th>
                <th className={th}>Level</th>
                <th className={th}>Capacity</th>
              </tr>
            }
          >
            {classes.data.data.map((c) => (
              <tr key={c.id} className="hover:bg-slate-50">
                <td className={`${td} font-mono text-xs`}>{c.code}</td>
                <td className={td}>
                  <Link to={`/classes/${c.id}`} className="font-medium text-brand-700 hover:underline">
                    {c.name}
                  </Link>
                </td>
                <td className={td}>{levelName(c.levelId)}</td>
                <td className={td}>{c.capacity ?? '—'}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

export function ClassDetailPage() {
  const { classGroupId = '' } = useParams();
  const group = useQuery({
    queryKey: ['class-groups', 'one', classGroupId],
    queryFn: () =>
      call(() => api.GET('/api/v1/class-groups/{class_group_id}', { params: { path: { class_group_id: classGroupId } } })),
    retry: false,
  });
  const members = useQuery({
    queryKey: ['class-groups', classGroupId, 'members'],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/class-groups/{class_group_id}/enrollments', {
          params: { path: { class_group_id: classGroupId } },
        }),
      ),
    retry: false,
  });

  if (group.error instanceof ApiError && group.error.status === 404) {
    return <EmptyState title="That class could not be found"><Link to="/classes" className="font-semibold text-brand-700 underline">Back to classes</Link></EmptyState>;
  }

  return (
    <>
      <Link to="/classes" className="mb-4 inline-block text-sm font-semibold text-brand-700">← Classes</Link>
      <PageHeader
        title={group.data?.name ?? 'Class'}
        description={group.data ? `${group.data.code}${group.data.capacity ? ` · up to ${group.data.capacity} pupils` : ''}` : undefined}
      />
      <Card title={members.data ? `Pupils (${members.data.data.length})` : 'Pupils'}>
        {members.isPending && <Loading />}
        <ErrorNotice error={members.error} onRetry={() => members.refetch()} />
        {members.data && members.data.data.length === 0 && <EmptyState title="Nobody is in this class yet" />}
        {members.data && members.data.data.length > 0 && (
          <Table
            head={
              <tr>
                <th className={th}>Admission no.</th>
                <th className={th}>Name</th>
                <th className={th}>Joined</th>
              </tr>
            }
          >
            {members.data.data.map((m) => (
              <tr key={m.studentId}>
                <td className={`${td} font-mono text-xs`}>{m.admissionNumber}</td>
                <td className={td}>
                  <Link to={`/students/${m.studentId}`} className="font-medium text-brand-700 hover:underline">
                    {fullName(m)}
                  </Link>
                </td>
                <td className={td}>{formatDate(m.startDate)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
