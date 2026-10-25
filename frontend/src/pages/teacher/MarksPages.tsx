import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, call, type Schemas } from '../../api/client';
import { ApiError } from '../../api/errors';
import { Dialog } from '../../components/Dialog';
import { Badge, Button, Card, EmptyState, ErrorNotice, Loading, PageHeader, SuccessNotice } from '../../components/ui';
import { fullName, position, score } from '../../lib/format';

// ── The teacher's subjects ──────────────────────────────────────────────────

export function MarksIndexPage() {
  const teaching = useQuery({
    queryKey: ['me', 'teaching'],
    queryFn: () => call(() => api.GET('/api/v1/me/teaching')),
  });

  return (
    <>
      <PageHeader title="Marks" description="Choose a subject to enter or correct its marks." />
      {teaching.isPending && <Loading />}
      <ErrorNotice error={teaching.error} onRetry={() => teaching.refetch()} />
      {teaching.data && teaching.data.data.length === 0 && (
        <EmptyState title="You have no subjects yet">An administrator assigns you to the subjects you teach.</EmptyState>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {teaching.data?.data.map((s) => (
          <section
            key={s.offeringId}
            aria-label={s.courseName}
            className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200"
          >
            <p className="font-semibold text-slate-900">
              {s.courseName} <span className="font-normal text-slate-500">({s.courseCode})</span>
            </p>
            <p className="mt-1 text-sm text-slate-600">
              {s.levelName} · {s.periodName} · {s.enrolled} pupils
            </p>
            {s.canEnterMarks ? (
              <Link to={`/marks/${s.offeringId}`} className="mt-3 inline-block text-sm font-semibold text-brand-700">
                Open marks →
              </Link>
            ) : (
              <p className="mt-3 text-sm text-slate-500">
                An administrator has to attach a marking scheme before marks can be entered.
              </p>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

// ── The grid ────────────────────────────────────────────────────────────────

type Grid = Schemas['MarksGridOut'];
type Code = 'ABSENT' | 'EXEMPT' | 'INCOMPLETE';

/** What a cell holds while being typed: a score, a code, or nothing. */
export function parseCell(text: string): { rawScore: number } | { specialCode: Code } | null | 'invalid' {
  const value = text.trim().toUpperCase();
  if (value === '') return null;
  if (['A', 'ABS', 'ABSENT'].includes(value)) return { specialCode: 'ABSENT' };
  if (['E', 'EX', 'EXEMPT'].includes(value)) return { specialCode: 'EXEMPT' };
  if (['I', 'INC', 'INCOMPLETE'].includes(value)) return { specialCode: 'INCOMPLETE' };
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? { rawScore: number } : 'invalid';
}

function cellText(cell: Grid['rows'][number]['marks'][string] | undefined): string {
  if (!cell) return '';
  if (cell.specialCode) return { ABSENT: 'A', EXEMPT: 'E', INCOMPLETE: 'I' }[cell.specialCode] ?? cell.specialCode;
  return cell.rawScore === null || cell.rawScore === undefined ? '' : score(cell.rawScore);
}

export function MarksGridPage() {
  const { offeringId = '' } = useParams();
  const queryClient = useQueryClient();
  const queryKey = ['marks', offeringId];
  const grid = useQuery({
    queryKey,
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/course-offerings/{offering_id}/marks', { params: { path: { offering_id: offeringId } } }),
      ),
    retry: false,
  });
  const teaching = useQuery({
    queryKey: ['me', 'teaching'],
    queryFn: () => call(() => api.GET('/api/v1/me/teaching')),
  });
  const subject = teaching.data?.data.find((s) => s.offeringId === offeringId);

  // What each cell showed when loaded, and what it shows now.
  const [original, setOriginal] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!grid.data) return;
    const loaded: Record<string, string> = {};
    for (const row of grid.data.rows) {
      for (const c of grid.data.components) loaded[`${row.studentId}:${c.id}`] = cellText(row.marks[c.id]);
    }
    setOriginal(loaded);
    setEdits(loaded);
  }, [grid.data]);

  const changed = useMemo(
    () => Object.keys(edits).filter((key) => edits[key] !== original[key]),
    [edits, original],
  );

  const problems = useMemo(() => {
    const found: Record<string, string> = {};
    if (!grid.data) return found;
    for (const key of changed) {
      const parsed = parseCell(edits[key] ?? '');
      const component = grid.data.components.find((c) => c.id === key.split(':')[1]);
      if (parsed === 'invalid') found[key] = 'Enter a number, or A, E or I';
      else if (parsed === null && original[key] !== '') found[key] = 'A saved mark cannot be blanked; enter I if it is outstanding';
      else if (parsed && 'rawScore' in parsed && component && parsed.rawScore > component.maxRawScore)
        found[key] = `At most ${score(component.maxRawScore)}`;
    }
    return found;
  }, [changed, edits, original, grid.data]);

  const save = useMutation({
    mutationFn: () =>
      call(() =>
        api.PUT('/api/v1/course-offerings/{offering_id}/marks', {
          params: { path: { offering_id: offeringId } },
          body: {
            marks: changed.flatMap((key) => {
              const parsed = parseCell(edits[key] ?? '');
              if (!parsed || parsed === 'invalid') return [];
              const [studentId = '', assessmentComponentId = ''] = key.split(':');
              return [{ studentId, assessmentComponentId, ...parsed }];
            }),
          },
        }),
      ),
    onSuccess: (result) => {
      setMessage(`Saved ${result.recorded} marks. Totals, grades and positions are updated.`);
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const submit = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/course-offerings/{offering_id}/results/submit', {
          params: { path: { offering_id: offeringId } },
          body: {},
        }),
      ),
    onSuccess: (result) => {
      setConfirming(false);
      setMessage(`Results submitted for ${result.submitted} pupils.`);
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  if (grid.isPending) return <Loading />;
  if (grid.error instanceof ApiError && grid.error.status === 404) {
    return (
      <EmptyState title="This subject is not one of yours">
        <Link to="/marks" className="font-semibold text-brand-700 underline">Back to your subjects</Link>
      </EmptyState>
    );
  }
  if (grid.error) return <ErrorNotice error={grid.error} onRetry={() => grid.refetch()} />;

  const data = grid.data;
  const outstanding = data.rows.filter((r) => r.total === null || r.total === undefined).length;
  const savable = changed.length > 0 && Object.keys(problems).length === 0;
  // On published report cards: the API refuses any change, so the grid says
  // so up front instead of letting a teacher type and then be refused.
  const locked = data.rows.some((r) => r.status === 'LOCKED');

  return (
    <>
      <Link to="/marks" className="mb-4 inline-block text-sm font-semibold text-brand-700">← Your subjects</Link>
      <PageHeader
        title={subject ? `${subject.courseName} marks` : 'Marks'}
        description={
          <>
            {subject ? `${subject.levelName} · ${subject.periodName} · ` : ''}
            {data.schemeName} · graded on {data.gradingScaleName}
            {locked ? (
              <span className="ml-2">
                <Badge status="LOCKED">Published</Badge>
              </span>
            ) : (
              data.submitted && (
                <span className="ml-2">
                  <Badge status="SUBMITTED">Submitted</Badge>
                </span>
              )
            )}
          </>
        }
        actions={
          !locked && (
            <>
              <Button variant="secondary" disabled={changed.length === 0} onClick={() => setEdits(original)}>
                Undo changes
              </Button>
              <Button busy={save.isPending} disabled={!savable} onClick={() => save.mutate()}>
                Save {changed.length > 0 ? `${changed.length} ` : ''}marks
              </Button>
            </>
          )
        }
      />

      {locked ? (
        <p className="mb-3 rounded-md bg-sky-50 p-3 text-sm text-sky-900 ring-1 ring-inset ring-sky-200">
          These results are on published report cards, so their marks can no longer be changed here. Changing a
          published mark needs a grade amendment, approved by a second member of staff. Ask the school office.
        </p>
      ) : (
        <p className="mb-3 text-sm text-slate-600">
          Type a score, or <strong>A</strong> for absent (counts as zero), <strong>E</strong> for exempt (left out
          of the total), <strong>I</strong> for incomplete (no total yet).
        </p>
      )}

      <div className="space-y-3">
        {message && <SuccessNotice>{message}</SuccessNotice>}
        <ErrorNotice error={save.error} />
      </div>

      <Card className="mt-3">
        {data.rows.length === 0 ? (
          <EmptyState title="Nobody is enrolled in this subject" />
        ) : (
          <div className="-mx-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Pupil</th>
                  {data.components.map((c) => (
                    <th key={c.id} className="px-3 py-2.5 text-center normal-case">
                      <span className="block font-semibold uppercase">{c.name}</span>
                      <span className="block font-normal text-slate-500">
                        out of {score(c.maxRawScore)} · {score(c.weightPercent)}%
                      </span>
                    </th>
                  ))}
                  <th className="px-3 py-2.5 text-right">Total</th>
                  <th className="px-3 py-2.5">Grade</th>
                  <th className="px-3 py-2.5">Position</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.rows.map((row) => (
                  <tr key={row.studentId}>
                    <td className="px-4 py-2">
                      <p className="font-medium text-slate-900">{fullName(row)}</p>
                      <p className="text-xs text-slate-500">{row.admissionNumber}</p>
                    </td>
                    {data.components.map((c) => {
                      const key = `${row.studentId}:${c.id}`;
                      const dirty = edits[key] !== original[key];
                      const problem = problems[key];
                      return (
                        <td key={c.id} className="px-3 py-2 text-center">
                          <input
                            readOnly={locked}
                            value={edits[key] ?? ''}
                            onChange={(e) => {
                              setMessage(null);
                              setEdits((all) => ({ ...all, [key]: e.target.value }));
                            }}
                            inputMode="decimal"
                            aria-label={`${c.name} for ${fullName(row)}`}
                            aria-invalid={problem ? true : undefined}
                            title={problem}
                            className={`w-20 rounded-md border-0 px-2 py-1.5 text-center text-sm ring-1 ring-inset focus:ring-2 focus:ring-brand-600 ${
                              problem
                                ? 'bg-red-50 ring-red-500'
                                : dirty
                                  ? 'bg-amber-50 ring-amber-400'
                                  : locked
                                    ? 'bg-slate-50 text-slate-600 ring-slate-200'
                                    : 'ring-slate-300'
                            }`}
                          />
                          {problem && <p className="mt-1 text-xs text-red-700">{problem}</p>}
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 text-right font-semibold">{score(row.total)}</td>
                    <td className="px-3 py-2">{row.gradeLabel ?? '—'}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{position(row.position, row.positionTied)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {data.rows.length > 0 && !locked && (
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <Button variant="secondary" disabled={changed.length > 0} onClick={() => setConfirming(true)}>
            Submit results
          </Button>
          <span className="text-sm text-slate-600">
            {changed.length > 0
              ? 'Save your changes before submitting.'
              : outstanding > 0
                ? `${outstanding} pupils still have marks outstanding.`
                : 'Every pupil has a total.'}
          </span>
        </div>
      )}

      <Dialog open={confirming} title="Submit these results?" onClose={() => setConfirming(false)}>
        <p className="text-sm text-slate-700">
          Submitting tells the school these results are finished and ready for report cards. You can still correct
          a mark until the report cards are published.
        </p>
        <div className="mt-4">
          <ErrorNotice error={submit.error} />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button busy={submit.isPending} onClick={() => submit.mutate()}>
            Submit results
          </Button>
        </div>
      </Dialog>
    </>
  );
}
