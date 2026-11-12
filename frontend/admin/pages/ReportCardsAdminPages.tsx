/**
 * Build, review, publish — three steps, and the last two need two people.
 *
 * The API refuses a publish by whoever reviewed the batch, so the review step
 * is a real second pair of eyes rather than a formality. This page explains
 * that instead of offering a button that would only be refused.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { api, call } from '../../src/api/client';
import { useMe } from '../../src/auth/AuthProvider';
import { Dialog } from '../../src/components/Dialog';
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
  Table,
  TextInput,
  td,
  th,
} from '../../src/components/ui';
import { formatDateTime, fullName, periodLabel, position, score } from '../../src/lib/format';
import { useYears } from '../../src/lib/lookups';

const SIGNERS = ['CLASS_TEACHER', 'HEAD_OF_DEPARTMENT', 'HEAD_OF_SCHOOL', 'DEAN', 'REGISTRAR'] as const;

// ── Choosing a class and term ───────────────────────────────────────────────

export function ReportCardsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const years = useYears();
  const [yearId, setYearId] = useState('');
  const [periodId, setPeriodId] = useState('');
  const [classId, setClassId] = useState('');
  const shownYearId = yearId || years.data?.data.find((y) => y.isCurrent)?.id || years.data?.data[0]?.id || '';

  const periods = useQuery({
    queryKey: ['academic-periods', shownYearId],
    queryFn: () =>
      call(() => api.GET('/api/v1/academic-periods', { params: { query: { academicYearId: shownYearId } } })),
    enabled: Boolean(shownYearId),
  });
  const period = periods.data?.data.find((p) => p.id === periodId) ?? periods.data?.data[0];
  const classes = useQuery({
    queryKey: ['class-groups', shownYearId],
    queryFn: () =>
      call(() => api.GET('/api/v1/class-groups', { params: { query: { academicYearId: shownYearId } } })),
    enabled: Boolean(shownYearId),
  });
  const classesForPeriod = classes.data?.data.filter((c) => !period || c.levelId === period.levelId) ?? [];
  const chosenClass = classesForPeriod.find((c) => c.id === classId) ?? classesForPeriod[0];

  const batches = useQuery({
    queryKey: ['report-card-batches', period?.id],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/report-card-batches', { params: { query: { academicPeriodId: period?.id } } }),
      ),
    enabled: Boolean(period),
  });

  const build = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/report-card-batches', {
          body: { academicPeriodId: period?.id ?? '', classGroupId: chosenClass?.id ?? '' },
        }),
      ),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['report-card-batches'] });
      navigate(`/report-cards/batches/${result.batchId}`, {
        state: { built: result.cards, skipped: result.skipped.length },
      });
    },
  });

  const className = (id: string) => classes.data?.data.find((c) => c.id === id)?.name ?? '—';

  return (
    <>
      <PageHeader
        title="Report cards"
        description="Build a class’s cards from its submitted results, then review and publish them."
      />

      <Card title="Build a class’s report cards" className="mb-6">
        <div className="grid gap-4 sm:grid-cols-3">
          <SelectInput label="Year" value={shownYearId} onChange={(e) => { setYearId(e.target.value); setPeriodId(''); setClassId(''); }}>
            {years.data?.data.map((y) => (
              <option key={y.id} value={y.id}>
                {y.name}
              </option>
            ))}
          </SelectInput>
          <SelectInput label="Term or semester" value={period?.id ?? ''} onChange={(e) => { setPeriodId(e.target.value); setClassId(''); }}>
            {periods.data?.data.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectInput>
          <SelectInput label="Class" value={chosenClass?.id ?? ''} onChange={(e) => setClassId(e.target.value)}>
            {classesForPeriod.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </SelectInput>
        </div>
        {periods.data && periods.data.data.length === 0 && (
          <p className="mt-3 text-sm text-slate-600">This year has no terms yet.</p>
        )}
        {period && classesForPeriod.length === 0 && (
          <p className="mt-3 text-sm text-slate-600">No class at this level in this year yet.</p>
        )}
        <div className="mt-4 space-y-3">
          <ErrorNotice error={build.error} />
          <Button busy={build.isPending} disabled={!period || !chosenClass} onClick={() => build.mutate()}>
            Build report cards
          </Button>
          <p className="text-xs text-slate-500">
            Building again replaces the drafts, so it is safe to rebuild after a teacher corrects a mark.
          </p>
        </div>
      </Card>

      <Card title={period ? `Built for ${period.name}` : 'Built batches'}>
        {batches.isPending && period && <Loading />}
        <ErrorNotice error={batches.error} onRetry={() => batches.refetch()} />
        {batches.data && batches.data.data.length === 0 && (
          <EmptyState title="Nothing built for this term yet" />
        )}
        {batches.data && batches.data.data.length > 0 && (
          <Table
            head={
              <tr>
                <th className={th}>Class</th>
                <th className={th}>Cards</th>
                <th className={th}>Status</th>
                <th className={th}>Published</th>
                <th className={th} />
              </tr>
            }
          >
            {batches.data.data.map((b) => (
              <tr key={b.id}>
                <td className={`${td} font-medium`}>{className(b.classGroupId)}</td>
                <td className={td}>{b.studentCount}</td>
                <td className={td}>
                  <Badge status={b.status} />
                </td>
                <td className={td}>{formatDateTime(b.publishedAt)}</td>
                <td className={`${td} text-right`}>
                  <Link to={`/report-cards/batches/${b.id}`} className="text-sm font-semibold text-brand-700">
                    Open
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

// ── One batch ───────────────────────────────────────────────────────────────

export function BatchPage() {
  const { batchId = '' } = useParams();
  const me = useMe();
  const queryClient = useQueryClient();
  const [signing, setSigning] = useState(false);
  // Arriving straight from a build, say what it did, including who was left
  // out: a pupil with no submitted results gets no card rather than an empty one.
  const built = useLocation().state as { built?: number; skipped?: number } | null;
  const [notice, setNotice] = useState<string | null>(
    built?.built !== undefined
      ? `Built ${built.built} report cards.` +
          (built.skipped ? ` ${built.skipped} pupils were left out: they have no submitted results yet.` : '')
      : null,
  );

  const batches = useQuery({
    queryKey: ['report-card-batches', 'all'],
    queryFn: () => call(() => api.GET('/api/v1/report-card-batches')),
  });
  const batch = batches.data?.data.find((b) => b.id === batchId);
  const cards = useQuery({
    queryKey: ['report-card-batches', batchId, 'cards'],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/report-card-batches/{batch_id}/report-cards', { params: { path: { batch_id: batchId } } }),
      ),
  });
  const members = useQuery({
    queryKey: ['class-groups', batch?.classGroupId, 'members'],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/class-groups/{class_group_id}/enrollments', {
          params: { path: { class_group_id: batch?.classGroupId ?? '' } },
        }),
      ),
    enabled: Boolean(batch),
  });
  const pupil = (studentId: string) => members.data?.data.find((m) => m.studentId === studentId);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['report-card-batches'] });
  };
  const review = useMutation({
    mutationFn: () =>
      call(() => api.POST('/api/v1/report-card-batches/{batch_id}/review', { params: { path: { batch_id: batchId } } })),
    onSuccess: () => {
      setNotice('Reviewed. Another administrator can now publish these cards.');
      refresh();
    },
  });
  const publish = useMutation({
    mutationFn: () =>
      call(() => api.POST('/api/v1/report-card-batches/{batch_id}/publish', { params: { path: { batch_id: batchId } } })),
    onSuccess: (result) => {
      setNotice(`Published ${result.published} report cards. Parents and pupils can see them now.`);
      refresh();
    },
  });

  if (batches.isPending || cards.isPending) return <Loading />;
  if (!batch) {
    return <EmptyState title="That batch could not be found"><Link to="/report-cards" className="font-semibold text-brand-700 underline">Back to report cards</Link></EmptyState>;
  }

  const first = cards.data?.data[0];
  const reviewedByMe = batch.reviewedBy === me.id;

  return (
    <>
      <Link to="/report-cards" className="mb-4 inline-block text-sm font-semibold text-brand-700">← Report cards</Link>
      <PageHeader
        title={first ? `${first.className ?? 'Class'} · ${first.periodName ?? periodLabel(first.periodType)}` : 'Report cards'}
        description={
          <>
            <Badge status={batch.status} /> <span className="ml-2">{batch.studentCount} cards</span>
            {batch.reviewedAt && <span className="ml-2">· reviewed {formatDateTime(batch.reviewedAt)}</span>}
            {batch.publishedAt && <span className="ml-2">· published {formatDateTime(batch.publishedAt)}</span>}
          </>
        }
        actions={
          <>
            {batch.status === 'DRAFT' && (
              <Button busy={review.isPending} disabled={batch.studentCount === 0} onClick={() => review.mutate()}>
                Mark as reviewed
              </Button>
            )}
            {batch.status === 'ADMIN_REVIEWED' && (
              <Button busy={publish.isPending} disabled={reviewedByMe} onClick={() => publish.mutate()}>
                Publish to parents
              </Button>
            )}
            {batch.status === 'PUBLISHED' && (
              <Button variant="secondary" onClick={() => setSigning(true)}>
                Sign off
              </Button>
            )}
          </>
        }
      />

      <div className="mb-4 space-y-3">
        {notice && <SuccessNotice>{notice}</SuccessNotice>}
        {batch.status === 'ADMIN_REVIEWED' && reviewedByMe && (
          <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
            You reviewed these cards, so another administrator has to publish them. A second pair of eyes is the
            point of the review.
          </p>
        )}
        <ErrorNotice error={review.error ?? publish.error} />
        <ErrorNotice error={cards.error} onRetry={() => cards.refetch()} />
      </div>

      <Card>
        {cards.data && cards.data.data.length === 0 && (
          <EmptyState title="No cards in this batch">
            Pupils need submitted results before a card can be built for them.
          </EmptyState>
        )}
        {cards.data && cards.data.data.length > 0 && (
          <Table
            head={
              <tr>
                <th className={th}>Position</th>
                <th className={th}>Pupil</th>
                <th className={th}>{first?.periodType === 'SEMESTER' ? 'GPA' : 'Average'}</th>
                <th className={th}>Subjects</th>
                <th className={th}>Status</th>
                <th className={th} />
              </tr>
            }
          >
            {cards.data.data.map((card) => {
              const who = pupil(card.studentId);
              return (
                <tr key={card.id}>
                  <td className={`${td} whitespace-nowrap`}>{position(card.overallPosition, card.positionTied)}</td>
                  <td className={td}>
                    <span className="font-medium text-slate-900">{who ? fullName(who) : 'Pupil'}</span>
                    {who && <span className="ml-2 font-mono text-xs text-slate-500">{who.admissionNumber}</span>}
                  </td>
                  <td className={td}>{score(card.periodType === 'SEMESTER' ? card.semesterGpa : card.overallAverage)}</td>
                  <td className={td}>{card.subjectsCount}</td>
                  <td className={td}>
                    <Badge status={card.status} />
                  </td>
                  <td className={`${td} text-right`}>
                    <Link to={`/report-cards/cards/${card.id}`} className="text-sm font-semibold text-brand-700">
                      Open
                    </Link>
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>

      <SignOffDialog open={signing} batchId={batchId} onClose={() => setSigning(false)} onSigned={setNotice} />
    </>
  );
}

function SignOffDialog({
  open,
  batchId,
  onClose,
  onSigned,
}: {
  open: boolean;
  batchId: string;
  onClose: () => void;
  onSigned: (message: string) => void;
}) {
  const [signerRole, setRole] = useState<(typeof SIGNERS)[number]>('HEAD_OF_SCHOOL');
  const [remark, setRemark] = useState('');
  const sign = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/report-card-batches/{batch_id}/signoff', {
          params: { path: { batch_id: batchId } },
          body: { signerRole, remark: remark.trim() || null },
        }),
      ),
    onSuccess: () => {
      onSigned('Signed. A signature cannot be changed once given.');
      onClose();
    },
  });
  return (
    <Dialog open={open} title="Sign off these report cards" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          sign.mutate();
        }}
      >
        <SelectInput label="Signing as" value={signerRole} onChange={(e) => setRole(e.target.value as (typeof SIGNERS)[number])}>
          {SIGNERS.map((r) => (
            <option key={r} value={r}>
              {r.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}
            </option>
          ))}
        </SelectInput>
        <TextInput label="Remark" maxLength={500} value={remark} onChange={(e) => setRemark(e.target.value)} hint="Optional" />
        <ErrorNotice error={sign.error} shownFields={['signerRole', 'remark']} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={sign.isPending}>
            Sign
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
