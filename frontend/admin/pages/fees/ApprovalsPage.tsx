/**
 * Refunds, credits and write-offs waiting for a second person (A31).
 *
 * Whoever asked cannot approve; approving asks the approver to confirm it is
 * them. Approving a refund means handing the money back now: it goes on the
 * ledger as paid out. Approving a credit or write-off pays the bill it names
 * (or the oldest unpaid one) the way money would.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, call, type Schemas } from '../../../src/api/client';
import { useCan, useMe } from '../../../src/auth/AuthProvider';
import { Dialog } from '../../../src/components/Dialog';
import { StepUpPrompt, needsStepUp } from '../../../src/components/StepUp';
import { Badge, Button, Card, EmptyState, ErrorNotice, Loading, PageHeader, SuccessNotice, TextArea, TextInput } from '../../../src/components/ui';
import { formatDateTime } from '../../../src/lib/format';
import { formatMoney } from '../../../src/lib/money';
import { methodName } from '../../../src/pages/fees/shared';

type Refund = Schemas['RefundOut'];
type Adjustment = Schemas['AdjustmentOut'];

export function adjustmentName(type: string): string {
  return type === 'WRITE_OFF' ? 'Write-off' : 'Credit';
}

export function ApprovalsPage() {
  const can = useCan();
  const [notice, setNotice] = useState<string | null>(null);
  const refunds = useQuery({
    queryKey: ['refunds', 'REQUESTED'],
    queryFn: () => call(() => api.GET('/api/v1/refunds', { params: { query: { status: 'REQUESTED' } } })),
    enabled: can('refunds.request'),
  });
  const adjustments = useQuery({
    queryKey: ['account-adjustments', 'PENDING'],
    queryFn: () => call(() => api.GET('/api/v1/account-adjustments', { params: { query: { status: 'PENDING' } } })),
    enabled: can('adjustments.request'),
  });
  const pending = (refunds.isPending && can('refunds.request')) || (adjustments.isPending && can('adjustments.request'));
  const nothing = !pending && (refunds.data?.data.length ?? 0) === 0 && (adjustments.data?.data.length ?? 0) === 0;

  return (
    <>
      <Link to="/fees" className="mb-4 inline-block text-sm font-semibold text-brand-700">
        ← Fees
      </Link>
      <PageHeader
        title="Refunds and adjustments"
        description="Money going back, and credits or write-offs, waiting for a second person. Whoever asked cannot approve."
      />
      {notice && (
        <div className="mb-4">
          <SuccessNotice>{notice}</SuccessNotice>
        </div>
      )}
      {pending && <Loading />}
      <ErrorNotice error={refunds.error ?? adjustments.error} />
      {nothing && <EmptyState title="Nothing waiting">Refunds, credits and write-offs asked for on a pupil’s account wait here.</EmptyState>}
      <div className="space-y-4">
        {refunds.data?.data.map((r) => <WaitingRefund key={r.id} refund={r} onDone={setNotice} />)}
        {adjustments.data?.data.map((a) => <WaitingAdjustment key={a.id} adjustment={a} onDone={setNotice} />)}
      </div>
    </>
  );
}

function Asked({ by, at, mine, reason }: { by: string; at: string; mine: boolean; reason: string }) {
  return (
    <>
      <p className="text-sm text-slate-800">{reason}</p>
      <p className="mt-2 text-xs text-slate-500">
        Asked by {by}, {formatDateTime(at)}
        {mine && ' · you asked, so somebody else approves it'}
      </p>
    </>
  );
}

/** Approve (after a fresh check) or turn down, in one dialog. */
function Decide({
  title,
  approveLabel,
  explain,
  extra,
  approve,
  reject,
  onClose,
}: {
  title: string;
  approveLabel: string;
  explain: string;
  extra?: ReactNode;
  approve: { mutate: () => void; isPending: boolean; error: unknown } | null;
  reject: { mutate: (reason: string) => void; isPending: boolean; error: unknown };
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'approve' | 'reject'>(approve ? 'approve' : 'reject');
  const [reason, setReason] = useState('');
  const confirmFirst = mode === 'approve' && approve !== null && needsStepUp(approve.error);
  return (
    <Dialog open title={title} onClose={onClose}>
      {confirmFirst ? (
        <StepUpPrompt reason="This moves money on a pupil’s account, so it checks it is really you." onConfirmed={() => approve!.mutate()} />
      ) : mode === 'approve' && approve ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">{explain}</p>
          {extra}
          <ErrorNotice error={approve.error} />
          <div className="flex justify-between gap-2">
            <Button variant="dangerGhost" onClick={() => setMode('reject')}>
              Turn it down instead
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button busy={approve.isPending} onClick={() => approve.mutate()}>
                {approveLabel}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            reject.mutate(reason.trim());
          }}
        >
          <TextArea label="Why" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          <ErrorNotice error={reject.error} shownFields={['reason']} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" busy={reject.isPending} disabled={reason.trim().length < 3}>
              Turn it down
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function WaitingRefund({ refund: r, onDone }: { refund: Refund; onDone: (message: string) => void }) {
  const me = useMe();
  const can = useCan();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<'approve' | 'reject' | null>(null);
  const [reference, setReference] = useState('');
  const mine = r.requestedById === me.id;
  const finish = (message: string) => {
    setOpen(null);
    onDone(message);
    void queryClient.invalidateQueries({ queryKey: ['refunds'] });
    void queryClient.invalidateQueries({ queryKey: ['fee-account', r.studentId] });
  };
  const approve = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/refunds/{refund_id}/approve', {
          params: { path: { refund_id: r.id } },
          body: { paidOutReference: reference.trim() || null },
        }),
      ),
    onSuccess: (done) =>
      finish(
        done.status === 'PROCESSING'
          ? `${formatMoney(r.amountMinor, r.currency)} is on its way back through the payment service (${r.refundNumber}). It completes when they confirm.`
          : done.status === 'FAILED'
            ? `The payment service could not send ${r.refundNumber} back: ${done.failureReason ?? 'no reason given'}.`
            : `${formatMoney(r.amountMinor, r.currency)} refunded to ${r.studentName}’s payer (${r.refundNumber}).`,
      ),
  });
  const reject = useMutation({
    mutationFn: (reason: string) =>
      call(() => api.POST('/api/v1/refunds/{refund_id}/reject', { params: { path: { refund_id: r.id } }, body: { reason } })),
    onSuccess: () => finish(`Refund ${r.refundNumber} was turned down.`),
  });

  return (
    <Card
      title={`Refund ${formatMoney(r.amountMinor, r.currency)} · ${r.studentName}`}
      actions={
        <>
          <Button variant="secondary" onClick={() => setOpen('reject')}>
            Turn down
          </Button>
          {!mine && can('refunds.approve') && (
            <Button onClick={() => setOpen('approve')}>{r.source === 'GATEWAY' ? 'Approve and send back' : 'Approve and pay out'}</Button>
          )}
        </>
      }
    >
      <p className="mb-2 text-sm text-slate-600">
        {r.refundNumber} · from payment {r.receiptNumber} · {methodName(r.method).toLowerCase()} · {r.admissionNumber}
      </p>
      <Asked by={r.requestedByName} at={r.requestedAt} mine={mine} reason={r.reason} />
      {open && (
        <Decide
          title={open === 'approve' ? `Pay out ${formatMoney(r.amountMinor, r.currency)}?` : 'Turn this refund down?'}
          approveLabel={r.source === 'GATEWAY' ? 'Approve and send back' : 'Approve and pay out'}
          explain={
            r.source === 'GATEWAY'
              ? `It goes back through the payment service to the ${methodName(r.method).toLowerCase()} it came from. When they confirm, it goes on ${r.studentName}’s account as paid out, and payment ${r.receiptNumber} then pays for that much less.`
              : `Approving says the money has gone back, by ${methodName(r.method).toLowerCase()}. It goes on ${r.studentName}’s account as paid out, and payment ${r.receiptNumber} then pays for that much less.`
          }
          extra={
            r.source !== 'GATEWAY' &&
            r.method !== 'CASH' && (
              <TextInput
                label="Transfer, mobile money or cheque number (optional)"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            )
          }
          approve={open === 'approve' ? approve : null}
          reject={reject}
          onClose={() => setOpen(null)}
        />
      )}
    </Card>
  );
}

function WaitingAdjustment({ adjustment: a, onDone }: { adjustment: Adjustment; onDone: (message: string) => void }) {
  const me = useMe();
  const can = useCan();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<'approve' | 'reject' | null>(null);
  const mine = a.requestedById === me.id;
  const name = adjustmentName(a.adjustmentType);
  const finish = (message: string) => {
    setOpen(null);
    onDone(message);
    void queryClient.invalidateQueries({ queryKey: ['account-adjustments'] });
    void queryClient.invalidateQueries({ queryKey: ['fee-account', a.studentId] });
  };
  const approve = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/account-adjustments/{adjustment_id}/approve', { params: { path: { adjustment_id: a.id } } }),
      ),
    onSuccess: () => finish(`${name} of ${formatMoney(a.amountMinor, a.currency)} for ${a.studentName} is approved.`),
  });
  const reject = useMutation({
    mutationFn: (reason: string) =>
      call(() =>
        api.POST('/api/v1/account-adjustments/{adjustment_id}/reject', {
          params: { path: { adjustment_id: a.id } },
          body: { reason },
        }),
      ),
    onSuccess: () => finish(`${name} ${a.adjustmentNumber} was turned down.`),
  });

  return (
    <Card
      title={`${name} ${formatMoney(a.amountMinor, a.currency)} · ${a.studentName}`}
      actions={
        <>
          <Button variant="secondary" onClick={() => setOpen('reject')}>
            Turn down
          </Button>
          {!mine && can('adjustments.approve') && <Button onClick={() => setOpen('approve')}>Approve</Button>}
        </>
      }
    >
      <p className="mb-2 text-sm text-slate-600">
        {a.adjustmentNumber}
        {a.invoiceNumber ? ` · on bill ${a.invoiceNumber}` : ' · on the account'} · {a.admissionNumber}
      </p>
      <Asked by={a.requestedByName} at={a.requestedAt} mine={mine} reason={a.reason} />
      {open && (
        <Decide
          title={open === 'approve' ? `Approve this ${name.toLowerCase()}?` : `Turn this ${name.toLowerCase()} down?`}
          approveLabel="Approve"
          explain={`${formatMoney(a.amountMinor, a.currency)} comes off what ${a.studentName} owes${
            a.invoiceNumber ? `, on bill ${a.invoiceNumber} first` : ', oldest bill first'
          }. ${a.adjustmentType === 'WRITE_OFF' ? 'It is recorded as written off, not as money received.' : 'It is recorded as a credit, not as money received.'}`}
          approve={open === 'approve' ? approve : null}
          reject={reject}
          onClose={() => setOpen(null)}
        />
      )}
    </Card>
  );
}

/** A refund's or adjustment's state, in words. */
export function DecisionBadge({ status }: { status: string }) {
  const words: Record<string, string> = {
    REQUESTED: 'Waiting',
    PENDING: 'Waiting',
    COMPLETED: 'Paid out',
    APPROVED: 'Approved',
    REJECTED: 'Turned down',
    FAILED: 'Failed',
    PROCESSING: 'With the payment service',
  };
  const tone = status === 'COMPLETED' ? 'APPROVED' : status === 'REQUESTED' ? 'PENDING' : status === 'REJECTED' ? 'REVOKED' : status;
  return <Badge status={tone}>{words[status] ?? status}</Badge>;
}
