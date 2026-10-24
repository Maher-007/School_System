/**
 * Report cards for the people they are about: a parent for their child, a
 * student for themselves, and an administrator for anyone.
 *
 * Each uses its OWN API route. The API serves a card through the route that
 * matches the reader's relationship to the pupil, and only published cards
 * to parents and students: a draft is "not found" to them, by design.
 */

import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { api, call, type Schemas } from '../api/client';
import { ApiError } from '../api/errors';
import { ReportCardView } from '../components/ReportCardView';
import { Card, EmptyState, ErrorNotice, Loading, PageHeader } from '../components/ui';
import { formatDate, fullName, periodLabel, position, score } from '../lib/format';

type Summary = Schemas['ReportCardSummaryOut'];

function CardList({ cards, linkTo }: { cards: Summary[]; linkTo: (id: string) => string }) {
  if (cards.length === 0) {
    return (
      <EmptyState title="No report cards yet">Report cards appear here once the school publishes them.</EmptyState>
    );
  }
  return (
    <ul className="divide-y divide-slate-100">
      {cards.map((card) => (
        <li key={card.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div>
            <p className="font-medium text-slate-900">
              {card.periodName ?? periodLabel(card.periodType)}
              {card.academicYearName ? `, ${card.academicYearName}` : ''}
            </p>
            <p className="text-sm text-slate-600">
              {card.periodType === 'SEMESTER'
                ? `GPA ${score(card.semesterGpa)}`
                : `Average ${score(card.overallAverage)} · ${position(card.overallPosition, card.positionTied)} of ${card.classSize ?? '—'}`}
              {card.publishedAt ? ` · published ${formatDate(card.publishedAt)}` : ''}
            </p>
          </div>
          <Link to={linkTo(card.id)} className="text-sm font-semibold text-brand-700">
            Open report card
          </Link>
        </li>
      ))}
    </ul>
  );
}

function NotFound({ what }: { what: string }) {
  return (
    <EmptyState title={`That ${what} could not be found`}>
      It may not have been published yet. <Link to="/" className="font-semibold text-brand-700 underline">Back to home</Link>
    </EmptyState>
  );
}

// ── Parents ─────────────────────────────────────────────────────────────────

export function ChildReportCardsPage() {
  const { studentId = '' } = useParams();
  const children = useQuery({
    queryKey: ['me', 'children'],
    queryFn: () => call(() => api.GET('/api/v1/me/children')),
  });
  const cards = useQuery({
    queryKey: ['me', 'children', studentId, 'report-cards'],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/me/children/{student_id}/report-cards', { params: { path: { student_id: studentId } } }),
      ),
    retry: false,
  });
  const child = children.data?.data.find((c) => c.id === studentId);

  return (
    <>
      <PageHeader
        title={child ? fullName(child) : 'Report cards'}
        description={child ? `${child.level.name} · ${child.admissionNumber}` : undefined}
      />
      <Card title="Report cards">
        {cards.isPending && <Loading />}
        {cards.error instanceof ApiError && cards.error.status === 404 ? (
          <NotFound what="pupil" />
        ) : (
          <ErrorNotice error={cards.error} onRetry={() => cards.refetch()} />
        )}
        {cards.data && <CardList cards={cards.data.data} linkTo={(id) => `/children/report-cards/${id}`} />}
      </Card>
    </>
  );
}

export function ChildReportCardPage() {
  const { cardId = '' } = useParams();
  const card = useQuery({
    queryKey: ['report-card', 'child', cardId],
    queryFn: () =>
      call(() => api.GET('/api/v1/me/children/report-cards/{card_id}', { params: { path: { card_id: cardId } } })),
    retry: false,
  });
  return <CardScreen query={card} back={card.data ? `/children/${card.data.studentId}` : '/'} />;
}

// ── Students ────────────────────────────────────────────────────────────────

export function MyReportCardsPage() {
  const cards = useQuery({
    queryKey: ['me', 'report-cards'],
    queryFn: () => call(() => api.GET('/api/v1/me/report-cards')),
  });
  return (
    <>
      <PageHeader title="My report cards" />
      <Card>
        {cards.isPending && <Loading />}
        <ErrorNotice error={cards.error} onRetry={() => cards.refetch()} />
        {cards.data && <CardList cards={cards.data.data} linkTo={(id) => `/my-report-cards/${id}`} />}
      </Card>
    </>
  );
}

export function MyReportCardPage() {
  const { cardId = '' } = useParams();
  const card = useQuery({
    queryKey: ['report-card', 'mine', cardId],
    queryFn: () => call(() => api.GET('/api/v1/me/report-cards/{card_id}', { params: { path: { card_id: cardId } } })),
    retry: false,
  });
  return <CardScreen query={card} back="/my-report-cards" />;
}

// ── Administrators ──────────────────────────────────────────────────────────

export function AdminReportCardPage() {
  const { cardId = '' } = useParams();
  const card = useQuery({
    queryKey: ['report-card', 'admin', cardId],
    queryFn: () => call(() => api.GET('/api/v1/report-cards/{card_id}', { params: { path: { card_id: cardId } } })),
    retry: false,
  });
  return (
    <CardScreen
      query={card}
      back={card.data?.batchId ? `/report-cards/batches/${card.data.batchId}` : '/report-cards'}
      showStatus
    />
  );
}

function CardScreen({
  query,
  back,
  showStatus = false,
}: {
  query: { isPending: boolean; error: unknown; data?: Schemas['ReportCardOut']; refetch: () => unknown };
  back: string;
  showStatus?: boolean;
}) {
  return (
    <>
      <Link to={back} className="no-print mb-4 inline-block text-sm font-semibold text-brand-700">
        ← Back
      </Link>
      {query.isPending && <Loading />}
      {query.error instanceof ApiError && query.error.status === 404 ? (
        <NotFound what="report card" />
      ) : (
        <ErrorNotice error={query.error} onRetry={() => query.refetch()} />
      )}
      {query.data && <ReportCardView card={query.data} showStatus={showStatus} />}
    </>
  );
}
