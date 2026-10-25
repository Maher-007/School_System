/**
 * Report cards for the people they are about: a parent for their child, a
 * student for themselves, and an administrator for anyone.
 *
 * Each uses its OWN API route. The API serves a card through the route that
 * matches the reader's relationship to the pupil, and only published cards
 * to parents and students: a draft is "not found" to them, by design.
 *
 * Parents and pupils never handle an internal id (decision E1): children and
 * cards come with references like `stu_…`, which their addresses use too.
 */

import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { api, call, type Schemas } from '../api/client';
import { ApiError } from '../api/errors';
import { ReportCardView } from '../components/ReportCardView';
import { Card, EmptyState, ErrorNotice, Loading, PageHeader } from '../components/ui';
import { formatDate, fullName, periodLabel, position, score } from '../lib/format';

type Summary = Schemas['PublicCardSummaryOut'];

function CardList({ cards, linkTo }: { cards: Summary[]; linkTo: (ref: string) => string }) {
  if (cards.length === 0) {
    return (
      <EmptyState title="No report cards yet">Report cards appear here once the school publishes them.</EmptyState>
    );
  }
  return (
    <ul className="divide-y divide-slate-100">
      {cards.map((card) => (
        <li key={card.ref} className="flex flex-wrap items-center justify-between gap-3 py-3">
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
          <Link to={linkTo(card.ref)} className="text-sm font-semibold text-brand-700">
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
  const { childRef = '' } = useParams();
  const children = useQuery({
    queryKey: ['me', 'children'],
    queryFn: () => call(() => api.GET('/api/v1/me/children')),
  });
  const cards = useQuery({
    queryKey: ['me', 'children', childRef, 'report-cards'],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/me/children/{student_ref}/report-cards', { params: { path: { student_ref: childRef } } }),
      ),
    retry: false,
  });
  const child = children.data?.data.find((c) => c.ref === childRef);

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
        {cards.data && <CardList cards={cards.data.data} linkTo={(ref) => `/children/report-cards/${ref}`} />}
      </Card>
    </>
  );
}

export function ChildReportCardPage() {
  const { cardRef = '' } = useParams();
  const card = useQuery({
    queryKey: ['report-card', 'child', cardRef],
    queryFn: () =>
      call(() => api.GET('/api/v1/me/children/report-cards/{card_ref}', { params: { path: { card_ref: cardRef } } })),
    retry: false,
  });
  return <CardScreen query={card} back={card.data ? `/children/${card.data.studentRef}` : '/'} />;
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
        {cards.data && <CardList cards={cards.data.data} linkTo={(ref) => `/my-report-cards/${ref}`} />}
      </Card>
    </>
  );
}

export function MyReportCardPage() {
  const { cardRef = '' } = useParams();
  const card = useQuery({
    queryKey: ['report-card', 'mine', cardRef],
    queryFn: () => call(() => api.GET('/api/v1/me/report-cards/{card_ref}', { params: { path: { card_ref: cardRef } } })),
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
  query: {
    isPending: boolean;
    error: unknown;
    data?: Schemas['ReportCardOut'] | Schemas['PublicReportCardOut'];
    refetch: () => unknown;
  };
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
