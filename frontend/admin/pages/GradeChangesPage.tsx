/**
 * Changes to published marks, from the administrator's side.
 *
 * A teacher asked; somebody else decides. Approving changes the mark,
 * recalculates the pupil's total and grade, and reissues their report card as
 * a new version, keeping the old one. It needs a fresh confirmation, because
 * it restates something a parent has already read.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, call, type Schemas } from '../../src/api/client';
import { Dialog } from '../../src/components/Dialog';
import { StepUpPrompt, needsStepUp } from '../../src/components/StepUp';
import { Button, Card, EmptyState, ErrorNotice, Loading, PageHeader, SuccessNotice, TextArea } from '../../src/components/ui';
import { formatDateTime } from '../../src/lib/format';
import { AmendmentStatus, markText, totalText } from '../../src/pages/teacher/AmendmentsPanel';

type Amendment = Schemas['AmendmentOut'];

export function GradeChangesPage() {
  const [show, setShow] = useState<'REQUESTED' | 'DECIDED'>('REQUESTED');
  const [notice, setNotice] = useState<string | null>(null);
  const waiting = useQuery({
    queryKey: ['grade-amendments', 'REQUESTED'],
    queryFn: () => call(() => api.GET('/api/v1/grade-amendments', { params: { query: { status: 'REQUESTED' } } })),
  });
  const decided = useQuery({
    queryKey: ['grade-amendments', 'all'],
    queryFn: () => call(() => api.GET('/api/v1/grade-amendments')),
    enabled: show === 'DECIDED',
  });
  const list =
    show === 'REQUESTED' ? (waiting.data?.data ?? []) : (decided.data?.data ?? []).filter((a) => a.status !== 'REQUESTED');
  const pending = show === 'REQUESTED' ? waiting.isPending : decided.isPending;

  return (
    <>
      <PageHeader
        title="Grade changes"
        description="Teachers’ requests to change a published mark. Approving one reissues the pupil’s report card as a new version."
      />
      <div className="mb-4 flex gap-2" role="tablist" aria-label="Which requests">
        {(
          [
            ['REQUESTED', `Waiting${waiting.data ? ` (${waiting.data.data.length})` : ''}`],
            ['DECIDED', 'Decided'],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            role="tab"
            aria-selected={show === value}
            variant={show === value ? 'primary' : 'secondary'}
            onClick={() => setShow(value)}
          >
            {label}
          </Button>
        ))}
      </div>
      {notice && (
        <div className="mb-4">
          <SuccessNotice>{notice}</SuccessNotice>
        </div>
      )}
      {pending && <Loading />}
      <ErrorNotice error={show === 'REQUESTED' ? waiting.error : decided.error} />
      {!pending && list.length === 0 && (
        <EmptyState title={show === 'REQUESTED' ? 'Nothing waiting' : 'Nothing decided yet'}>
          {show === 'REQUESTED' && 'When a teacher asks to change a published mark, it appears here.'}
        </EmptyState>
      )}
      <div className="space-y-4">
        {list.map((a) => (
          <AmendmentCard key={a.id} amendment={a} onDecided={setNotice} />
        ))}
      </div>
    </>
  );
}

function AmendmentCard({ amendment: a, onDecided }: { amendment: Amendment; onDecided: (message: string) => void }) {
  const queryClient = useQueryClient();
  const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);
  const [reason, setReason] = useState('');
  const [confirmFirst, setConfirmFirst] = useState(false);

  const done = (message: string) => {
    setDeciding(null);
    onDecided(message);
    void queryClient.invalidateQueries({ queryKey: ['grade-amendments'] });
  };
  const approve = useMutation({
    mutationFn: () =>
      call(() => api.POST('/api/v1/grade-amendments/{amendment_id}/approve', { params: { path: { amendment_id: a.id } } })),
    onSuccess: (result) =>
      done(`${a.studentName}’s ${a.courseName} mark is changed, and their report card is reissued as version ${result.reportCardVersion}.`),
    onError: (error) => setConfirmFirst(needsStepUp(error)),
  });
  const reject = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/grade-amendments/{amendment_id}/reject', {
          params: { path: { amendment_id: a.id } },
          body: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => done(`The change to ${a.studentName}’s ${a.courseName} mark was turned down.`),
    onError: (error) => setConfirmFirst(needsStepUp(error)),
  });
  const open = (which: 'approve' | 'reject') => {
    approve.reset();
    reject.reset();
    setConfirmFirst(false);
    setReason('');
    setDeciding(which);
  };

  return (
    <Card
      title={`${a.studentName} · ${a.courseName}`}
      actions={
        a.status === 'REQUESTED' ? (
          <>
            <Button variant="secondary" onClick={() => open('reject')}>
              Turn down
            </Button>
            <Button onClick={() => open('approve')}>Approve</Button>
          </>
        ) : (
          <AmendmentStatus status={a.status} />
        )
      }
    >
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">{a.componentName}</dt>
          <dd className="font-medium text-slate-900">
            {markText(a.oldRawScore, a.oldSpecialCode)} → {markText(a.newRawScore, a.newSpecialCode)}{' '}
            <span className="font-normal text-slate-500">out of {a.maxRawScore}</span>
          </dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-slate-500">Total and grade</dt>
          <dd className="font-medium text-slate-900">
            {totalText(a.oldTotal, a.oldGradeLabel)} → {totalText(a.newTotal, a.newGradeLabel)}
          </dd>
        </div>
        <div className="sm:col-span-2">
          <dt className="text-xs uppercase tracking-wide text-slate-500">Why</dt>
          <dd className="text-slate-800">{a.reason}</dd>
        </div>
      </dl>
      <p className="mt-3 text-xs text-slate-500">
        {a.admissionNumber} · asked by {a.requestedByName}, {formatDateTime(a.requestedAt)}
        {a.decidedByName && ` · decided by ${a.decidedByName}, ${formatDateTime(a.decidedAt)}`}
        {a.reportCardVersion && ` · card reissued as version ${a.reportCardVersion}`}
      </p>
      {a.rejectionReason && <p className="mt-1 text-xs text-red-700">Turned down: {a.rejectionReason}</p>}

      <Dialog
        open={deciding !== null}
        title={deciding === 'approve' ? 'Approve this change?' : 'Turn this change down?'}
        onClose={() => setDeciding(null)}
      >
        {confirmFirst ? (
          <StepUpPrompt
            reason="Changing a published grade restates a report card parents have read, so it checks it is really you."
            onConfirmed={() => {
              setConfirmFirst(false);
              if (deciding === 'approve') approve.mutate();
              else reject.mutate();
            }}
          />
        ) : deciding === 'approve' ? (
          <div className="space-y-4">
            <p className="text-sm text-slate-700">
              {a.studentName}’s {a.componentName.toLowerCase()} mark becomes {markText(a.newRawScore, a.newSpecialCode)},
              their {a.courseName} total {totalText(a.newTotal, a.newGradeLabel)}. Their report card is reissued as a
              new version; the current one is kept. Class positions stay as they were published.
            </p>
            <ErrorNotice error={needsStepUp(approve.error) ? null : approve.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDeciding(null)}>
                Cancel
              </Button>
              <Button busy={approve.isPending} onClick={() => approve.mutate()}>
                Approve and reissue
              </Button>
            </div>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              reject.mutate();
            }}
          >
            <TextArea
              label="Why"
              required
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              hint={`${a.requestedByName} will see this`}
            />
            <ErrorNotice error={needsStepUp(reject.error) ? null : reject.error} shownFields={['reason']} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDeciding(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="danger" busy={reject.isPending} disabled={reason.trim().length < 3}>
                Turn it down
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </Card>
  );
}
