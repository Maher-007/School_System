import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, call } from '../../api/client';
import { StepUpPrompt, needsStepUp } from '../../components/StepUp';
import { Badge, Button, Card, EmptyState, ErrorNotice, Loading, PageHeader, Table, td, th } from '../../components/ui';
import { formatDateTime, humanise, score } from '../../lib/format';

// ── Accounts ────────────────────────────────────────────────────────────────

export function UsersPage() {
  const users = useInfiniteQuery({
    queryKey: ['users'],
    queryFn: ({ pageParam }) =>
      call(() => api.GET('/api/v1/users', { params: { query: { limit: 25, cursor: pageParam } } })),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.page.nextCursor ?? undefined,
  });
  const rows = users.data?.pages.flatMap((p) => p.data) ?? [];

  return (
    <>
      <PageHeader title="Accounts" description="Everyone who has an account, newest first." />
      <Card>
        {users.isPending && <Loading />}
        <ErrorNotice error={users.error} onRetry={() => users.refetch()} />
        {users.data && rows.length === 0 && <EmptyState title="No accounts yet" />}
        {rows.length > 0 && (
          <Table
            head={
              <tr>
                <th className={th}>Name</th>
                <th className={th}>Phone</th>
                <th className={th}>Email</th>
                <th className={th}>Status</th>
                <th className={th}>Last signed in</th>
              </tr>
            }
          >
            {rows.map((u) => (
              <tr key={u.id}>
                <td className={`${td} font-medium`}>{[u.firstName, u.middleName, u.lastName].filter(Boolean).join(' ')}</td>
                <td className={td}>{u.mobileE164 ?? '—'}</td>
                <td className={td}>{u.email ?? '—'}</td>
                <td className={td}>
                  <Badge status={u.status} />
                </td>
                <td className={td}>{formatDateTime(u.lastLoginAt)}</td>
              </tr>
            ))}
          </Table>
        )}
        {users.hasNextPage && (
          <div className="mt-4">
            <Button variant="secondary" busy={users.isFetchingNextPage} onClick={() => users.fetchNextPage()}>
              Show more
            </Button>
          </div>
        )}
      </Card>
    </>
  );
}

// ── Grading scales (superadmin) ─────────────────────────────────────────────

export function GradingScalesPage() {
  const scales = useQuery({
    queryKey: ['grading-scales'],
    queryFn: () => call(() => api.GET('/api/v1/grading-scales')),
    retry: false,
  });

  return (
    <>
      <PageHeader
        title="Grading scales"
        description="How a score becomes a grade. A scale in use is never edited: a correction is a new version."
      />
      {scales.isPending && <Loading />}
      {needsStepUp(scales.error) ? (
        <StepUpPrompt onConfirmed={() => void scales.refetch()} />
      ) : (
        <ErrorNotice error={scales.error} onRetry={() => scales.refetch()} />
      )}
      {scales.data && scales.data.data.length === 0 && <EmptyState title="No grading scales yet" />}
      <div className="space-y-6">
        {scales.data?.data.map((scale) => (
          <Card
            key={scale.id}
            title={`${scale.name} · version ${scale.version}`}
            actions={<Badge status={scale.status} />}
          >
            <p className="mb-3 text-sm text-slate-600">
              {humanise(scale.scaleType)} · pass mark {score(scale.passMark)}
              {scale.description ? ` · ${scale.description}` : ''}
            </p>
            <Table
              head={
                <tr>
                  <th className={th}>Grade</th>
                  <th className={th}>From</th>
                  <th className={th}>Meaning</th>
                  {scale.scaleType === 'GRADE_POINTS' && <th className={th}>Points</th>}
                  <th className={th}>Pass</th>
                </tr>
              }
            >
              {scale.bands.map((band) => (
                <tr key={band.id}>
                  <td className={`${td} font-semibold`}>{band.gradeLabel}</td>
                  <td className={td}>{score(band.minScore)}</td>
                  <td className={td}>{band.interpretation ?? '—'}</td>
                  {scale.scaleType === 'GRADE_POINTS' && <td className={td}>{score(band.gradePoint)}</td>}
                  <td className={td}>{band.isPass ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </Table>
          </Card>
        ))}
      </div>
    </>
  );
}
