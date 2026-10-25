/**
 * Changing a mark after publication, from the teacher's side: ask, with a
 * reason, and see what happened to each request. An administrator who is
 * somebody else decides; approving reissues the pupil's report card.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { api, call, type Schemas } from '../../api/client';
import { ApiError } from '../../api/errors';
import { Dialog } from '../../components/Dialog';
import { Badge, Button, Card, ErrorNotice, SelectInput, TextArea, TextInput } from '../../components/ui';
import { formatDateTime, fullName, score } from '../../lib/format';
import { parseCell } from '../../lib/marks';

type Grid = Schemas['MarksGridOut'];

const CODE_TEXT: Record<string, string> = { ABSENT: 'Absent', EXEMPT: 'Exempt', INCOMPLETE: 'Incomplete' };

export function markText(raw: number | null | undefined, code: string | null | undefined): string {
  if (code) return CODE_TEXT[code] ?? code;
  return raw === null || raw === undefined ? 'no mark' : score(raw);
}

export function totalText(total: number | null | undefined, grade: string | null | undefined): string {
  if (total === null || total === undefined) return 'no total';
  return grade ? `${score(total)} (${grade})` : score(total);
}

const STATUS: Record<string, { tone: string; text: string }> = {
  REQUESTED: { tone: 'SUBMITTED', text: 'Waiting' },
  APPLIED: { tone: 'ACTIVE', text: 'Approved' },
  REJECTED: { tone: 'CANCELLED', text: 'Turned down' },
};

export function AmendmentStatus({ status }: { status: string }) {
  const s = STATUS[status] ?? { tone: status, text: status };
  return <Badge status={s.tone}>{s.text}</Badge>;
}

export function AmendmentsPanel({ offeringId, grid }: { offeringId: string; grid: Grid }) {
  const [asking, setAsking] = useState(false);
  const amendments = useQuery({
    queryKey: ['grade-amendments', offeringId],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/course-offerings/{offering_id}/grade-amendments', {
          params: { path: { offering_id: offeringId } },
        }),
      ),
  });
  const list = amendments.data?.data ?? [];

  return (
    <Card
      className="mt-6"
      title="Changes to published marks"
      actions={<Button onClick={() => setAsking(true)}>Request a change</Button>}
    >
      <ErrorNotice error={amendments.error} />
      {amendments.data && list.length === 0 && (
        <p className="text-sm text-slate-600">
          None yet. If a published mark is wrong, request a change: an administrator approves it, and the pupil’s
          report card is reissued.
        </p>
      )}
      {list.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {list.map((a) => (
            <li key={a.id} className="py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium text-slate-900">
                  {a.studentName} · {a.componentName}: {markText(a.oldRawScore, a.oldSpecialCode)} →{' '}
                  {markText(a.newRawScore, a.newSpecialCode)}
                </p>
                <AmendmentStatus status={a.status} />
              </div>
              <p className="mt-1 text-slate-600">
                Total {totalText(a.oldTotal, a.oldGradeLabel)} → {totalText(a.newTotal, a.newGradeLabel)} · “{a.reason}”
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Asked {formatDateTime(a.requestedAt)}
                {a.decidedByName && ` · ${a.status === 'REJECTED' ? 'turned down' : 'approved'} by ${a.decidedByName}`}
                {a.reportCardVersion && ` · report card reissued as version ${a.reportCardVersion}`}
              </p>
              {a.rejectionReason && <p className="mt-1 text-xs text-red-700">Why: {a.rejectionReason}</p>}
            </li>
          ))}
        </ul>
      )}
      <AskDialog open={asking} offeringId={offeringId} grid={grid} onClose={() => setAsking(false)} />
    </Card>
  );
}

function AskDialog({
  open,
  offeringId,
  grid,
  onClose,
}: {
  open: boolean;
  offeringId: string;
  grid: Grid;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [studentId, setStudentId] = useState('');
  const [componentId, setComponentId] = useState('');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) {
      setStudentId('');
      setComponentId('');
      setValue('');
      setReason('');
    }
  }, [open]);

  const row = grid.rows.find((r) => r.studentId === studentId) ?? grid.rows[0];
  const component = grid.components.find((c) => c.id === componentId) ?? grid.components[0];
  const current = row && component ? row.marks[component.id] : undefined;
  const parsed = parseCell(value);
  const problem =
    value.trim() === ''
      ? null
      : parsed === 'invalid' || parsed === null
        ? 'Enter a number, or A, E or I'
        : 'rawScore' in parsed && component && parsed.rawScore > component.maxRawScore
          ? `At most ${score(component.maxRawScore)}`
          : null;

  const ask = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/grade-amendments', {
          body: {
            courseOfferingId: offeringId,
            studentId: row?.studentId ?? '',
            assessmentComponentId: component?.id ?? '',
            newRawScore: parsed && parsed !== 'invalid' && 'rawScore' in parsed ? parsed.rawScore : null,
            newSpecialCode: parsed && parsed !== 'invalid' && 'specialCode' in parsed ? parsed.specialCode : null,
            reason: reason.trim(),
          },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['grade-amendments', offeringId] });
      onClose();
    },
  });
  const error = ask.error instanceof ApiError ? ask.error : null;

  return (
    <Dialog open={open} title="Request a change to a published mark" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          ask.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectInput label="Pupil" value={row?.studentId ?? ''} onChange={(e) => setStudentId(e.target.value)}>
            {grid.rows.map((r) => (
              <option key={r.studentId} value={r.studentId}>
                {fullName(r)}
              </option>
            ))}
          </SelectInput>
          <SelectInput label="Part" value={component?.id ?? ''} onChange={(e) => setComponentId(e.target.value)}>
            {grid.components.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} (out of {score(c.maxRawScore)})
              </option>
            ))}
          </SelectInput>
        </div>
        <p className="text-sm text-slate-700">
          Published mark:{' '}
          <strong>{markText(current?.rawScore, current?.specialCode)}</strong>
        </p>
        <TextInput
          label="Correct mark"
          required
          inputMode="decimal"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          error={problem ?? error?.fieldError('newRawScore')}
          hint="A score, or A for absent, E for exempt, I for incomplete"
        />
        <TextArea
          label="Why it needs to change"
          required
          rows={3}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          error={error?.fieldError('reason')}
          hint="Kept with the change, and shown to whoever approves it"
        />
        <ErrorNotice error={ask.error} shownFields={['newRawScore', 'reason']} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            busy={ask.isPending}
            disabled={!row || !component || value.trim() === '' || problem !== null || reason.trim().length < 3}
          >
            Send request
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
