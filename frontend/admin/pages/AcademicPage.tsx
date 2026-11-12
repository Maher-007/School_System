import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { api, call, type Schemas } from '../../src/api/client';
import { ApiError } from '../../src/api/errors';
import { Dialog } from '../../src/components/Dialog';
import { Badge, Button, Card, EmptyState, ErrorNotice, Loading, PageHeader, SelectInput, Table, TextInput, td, th } from '../../src/components/ui';
import { formatDate, periodLabel } from '../../src/lib/format';
import { nextOrdinal, optionalNumber } from '../lib/setup';
import { useYearGroups } from '../../src/lib/lookups';

type PeriodStatus = 'PLANNED' | 'OPEN' | 'MARKS_ENTRY_CLOSED' | 'CLOSED';

/** The moves the API allows, worded as the action they are. */
const NEXT_STEPS: Record<PeriodStatus, Array<{ to: PeriodStatus; label: string; variant?: 'danger' }>> = {
  PLANNED: [{ to: 'OPEN', label: 'Open' }],
  OPEN: [{ to: 'MARKS_ENTRY_CLOSED', label: 'Close marks entry' }],
  MARKS_ENTRY_CLOSED: [
    { to: 'OPEN', label: 'Reopen marks entry' },
    { to: 'CLOSED', label: 'Close', variant: 'danger' },
  ],
  CLOSED: [],
};

export function AcademicPage() {
  const queryClient = useQueryClient();
  const levels = useQuery({ queryKey: ['levels'], queryFn: () => call(() => api.GET('/api/v1/levels')) });
  const years = useQuery({
    queryKey: ['academic-years'],
    queryFn: () => call(() => api.GET('/api/v1/academic-years')),
  });
  const [yearId, setYearId] = useState('');
  const [addingYear, setAddingYear] = useState(false);
  const [addingTerm, setAddingTerm] = useState(false);
  const [closing, setClosing] = useState<Schemas['AcademicPeriodOut'] | null>(null);
  const [editingLevel, setEditingLevel] = useState<Schemas['LevelOut'] | 'new' | null>(null);
  const [addingYearTo, setAddingYearTo] = useState<Schemas['LevelOut'] | null>(null);
  const yearGroups = useYearGroups();

  const currentYear = years.data?.data.find((y) => y.isCurrent);
  const shownYearId = yearId || currentYear?.id || years.data?.data[0]?.id || '';

  const periods = useQuery({
    queryKey: ['academic-periods', shownYearId],
    queryFn: () =>
      call(() => api.GET('/api/v1/academic-periods', { params: { query: { academicYearId: shownYearId } } })),
    enabled: Boolean(shownYearId),
  });

  const setCurrent = useMutation({
    mutationFn: (id: string) =>
      call(() => api.POST('/api/v1/academic-years/{year_id}/set-current', { params: { path: { year_id: id } } })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['academic-years'] });
    },
  });

  const move = useMutation({
    mutationFn: ({ id, status }: { id: string; status: PeriodStatus }) =>
      call(() =>
        api.POST('/api/v1/academic-periods/{period_id}/status', {
          params: { path: { period_id: id } },
          body: { status },
        }),
      ),
    onSuccess: () => {
      setClosing(null);
      void queryClient.invalidateQueries({ queryKey: ['academic-periods'] });
    },
  });

  const levelOf = (id: string) => levels.data?.data.find((l) => l.id === id);

  return (
    <>
      <PageHeader title="Years and terms" description="The school calendar every register, mark and report card hangs off." />

      <div className="space-y-6">
        <Card
          title="Levels"
          actions={
            <Button variant="secondary" onClick={() => setEditingLevel('new')}>
              Add a level
            </Button>
          }
        >
          {levels.isPending && <Loading />}
          <ErrorNotice error={levels.error ?? yearGroups.error} onRetry={() => levels.refetch()} />
          {levels.data && levels.data.data.length === 0 && (
            <EmptyState title="No levels yet">Add the levels the school runs: JHS, SHS, University.</EmptyState>
          )}
          {levels.data && levels.data.data.length > 0 && (
            <Table
              head={
                <tr>
                  <th className={th}>Code</th>
                  <th className={th}>Name</th>
                  <th className={th}>Runs</th>
                  <th className={th}>Years</th>
                  <th className={th} />
                </tr>
              }
            >
              {levels.data.data.map((l) => {
                const years = yearGroups.data?.data.filter((g) => g.levelId === l.id) ?? [];
                return (
                  <tr key={l.id}>
                    <td className={`${td} font-mono text-xs`}>{l.code}</td>
                    <td className={`${td} font-medium`}>{l.name}</td>
                    <td className={td}>
                      {l.periodsPerYear} {periodLabel(l.periodType, l.periodsPerYear !== 1).toLowerCase()} a year
                    </td>
                    <td className={td}>
                      {years.length > 0 ? years.map((g) => g.name).join(', ') : <Badge status="SUBMITTED">None yet</Badge>}
                    </td>
                    <td className={`${td} text-right whitespace-nowrap`}>
                      <Button variant="ghost" onClick={() => setAddingYearTo(l)}>
                        Add a year
                      </Button>
                      <Button variant="ghost" onClick={() => setEditingLevel(l)}>
                        Rename
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </Table>
          )}
          <p className="mt-3 text-xs text-slate-500">
            A level’s years (JHS 1, JHS 2…) are what its classes belong to. Whether a level runs terms or semesters
            is fixed when it is created.
          </p>
        </Card>

        <Card title="Academic years" actions={<Button variant="secondary" onClick={() => setAddingYear(true)}>Add a year</Button>}>
          {years.isPending && <Loading />}
          <ErrorNotice error={years.error} onRetry={() => years.refetch()} />
          <ErrorNotice error={setCurrent.error} />
          {years.data && years.data.data.length === 0 && <EmptyState title="No academic years yet" />}
          {years.data && years.data.data.length > 0 && (
            <Table
              head={
                <tr>
                  <th className={th}>Year</th>
                  <th className={th}>Runs</th>
                  <th className={th}>Status</th>
                  <th className={th} />
                </tr>
              }
            >
              {years.data.data.map((y) => (
                <tr key={y.id}>
                  <td className={`${td} font-medium`}>
                    {y.name} {y.isCurrent && <Badge status="ACTIVE">Current</Badge>}
                  </td>
                  <td className={td}>
                    {formatDate(y.startDate)} – {formatDate(y.endDate)}
                  </td>
                  <td className={td}>
                    <Badge status={y.status} />
                  </td>
                  <td className={`${td} text-right`}>
                    {!y.isCurrent && y.status !== 'CLOSED' && (
                      <Button
                        variant="ghost"
                        busy={setCurrent.isPending && setCurrent.variables === y.id}
                        onClick={() => setCurrent.mutate(y.id)}
                      >
                        Make current
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <Card
          title="Terms and semesters"
          actions={
            <Button variant="secondary" disabled={!shownYearId} onClick={() => setAddingTerm(true)}>
              Add a term
            </Button>
          }
        >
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
          {periods.isPending && shownYearId && <Loading />}
          <ErrorNotice error={periods.error} onRetry={() => periods.refetch()} />
          <ErrorNotice error={move.error} />
          {periods.data && periods.data.data.length === 0 && (
            <EmptyState title="No terms in this year yet">Add the terms or semesters for each level.</EmptyState>
          )}
          {periods.data && periods.data.data.length > 0 && (
            <Table
              head={
                <tr>
                  <th className={th}>Name</th>
                  <th className={th}>Level</th>
                  <th className={th}>Runs</th>
                  <th className={th}>Status</th>
                  <th className={th} />
                </tr>
              }
            >
              {periods.data.data.map((p) => (
                <tr key={p.id}>
                  <td className={`${td} font-medium`}>{p.name}</td>
                  <td className={td}>{levelOf(p.levelId)?.name ?? '—'}</td>
                  <td className={td}>
                    {formatDate(p.startDate)} – {formatDate(p.endDate)}
                  </td>
                  <td className={td}>
                    <Badge status={p.status} />
                  </td>
                  <td className={`${td} text-right whitespace-nowrap`}>
                    {NEXT_STEPS[p.status as PeriodStatus]?.map((step) => (
                      <Button
                        key={step.to}
                        variant={step.variant === 'danger' ? 'dangerGhost' : 'ghost'}
                        busy={move.isPending && move.variables?.id === p.id && move.variables.status === step.to}
                        onClick={() =>
                          step.to === 'CLOSED' ? setClosing(p) : move.mutate({ id: p.id, status: step.to })
                        }
                      >
                        {step.label}
                      </Button>
                    ))}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>

      <Dialog open={closing !== null} title={`Close ${closing?.name ?? ''}?`} onClose={() => setClosing(null)}>
        <p className="text-sm text-slate-700">
          A closed {periodLabel(closing?.periodType).toLowerCase()} cannot be reopened from here. Close it once its
          report cards are published.
        </p>
        <ErrorNotice error={move.error} />
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setClosing(null)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            busy={move.isPending}
            onClick={() => closing && move.mutate({ id: closing.id, status: 'CLOSED' })}
          >
            Close it
          </Button>
        </div>
      </Dialog>

      <LevelDialog
        open={editingLevel !== null}
        level={editingLevel === 'new' ? null : editingLevel}
        onClose={() => setEditingLevel(null)}
      />
      <YearGroupDialog
        open={addingYearTo !== null}
        level={addingYearTo}
        yearGroups={yearGroups.data?.data ?? []}
        onClose={() => setAddingYearTo(null)}
      />
      <AddYearDialog open={addingYear} onClose={() => setAddingYear(false)} />
      <AddTermDialog
        open={addingTerm}
        yearId={shownYearId}
        levels={levels.data?.data ?? []}
        onClose={() => setAddingTerm(false)}
      />
    </>
  );
}

function AddYearDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [startDate, setStart] = useState('');
  const [endDate, setEnd] = useState('');
  const create = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/academic-years', { body: { name: name.trim(), startDate, endDate } })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['academic-years'] });
      onClose();
    },
  });
  const error = create.error instanceof ApiError ? create.error : null;
  return (
    <Dialog open={open} title="Add an academic year" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <TextInput label="Name" placeholder="2026/2027" required value={name} onChange={(e) => setName(e.target.value)} error={error?.fieldError('name')} hint="Two years, like 2026/2027" />
        <div className="grid gap-4 sm:grid-cols-2">
          <TextInput label="Starts" type="date" required value={startDate} onChange={(e) => setStart(e.target.value)} error={error?.fieldError('startDate')} />
          <TextInput label="Ends" type="date" required value={endDate} onChange={(e) => setEnd(e.target.value)} error={error?.fieldError('endDate')} />
        </div>
        <ErrorNotice error={create.error} shownFields={['name', 'startDate', 'endDate']} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={create.isPending}>
            Add year
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AddTermDialog({
  open,
  yearId,
  levels,
  onClose,
}: {
  open: boolean;
  yearId: string;
  levels: Schemas['LevelOut'][];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [levelId, setLevelId] = useState('');
  const [sequence, setSequence] = useState('1');
  const [name, setName] = useState('');
  const [startDate, setStart] = useState('');
  const [endDate, setEnd] = useState('');
  const level = levels.find((l) => l.id === (levelId || levels[0]?.id));

  const create = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/academic-periods', {
          body: {
            academicYearId: yearId,
            levelId: level?.id ?? '',
            sequence: Number(sequence),
            name: name.trim() || `${periodLabel(level?.periodType)} ${sequence}`,
            startDate,
            endDate,
            // A summer session exists only for semester levels; terms are always regular.
            kind: 'REGULAR',
          },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['academic-periods'] });
      onClose();
    },
  });
  const error = create.error instanceof ApiError ? create.error : null;

  return (
    <Dialog open={open} title={`Add a ${periodLabel(level?.periodType).toLowerCase()}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <SelectInput label="Level" value={level?.id ?? ''} onChange={(e) => setLevelId(e.target.value)}>
          {levels.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name} ({periodLabel(l.periodType, true).toLowerCase()})
            </option>
          ))}
        </SelectInput>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectInput label="Which one" value={sequence} onChange={(e) => setSequence(e.target.value)} error={error?.fieldError('sequence')}>
            {Array.from({ length: level?.periodsPerYear ?? 3 }, (_, i) => String(i + 1)).map((n) => (
              <option key={n} value={n}>
                {periodLabel(level?.periodType)} {n}
              </option>
            ))}
          </SelectInput>
          <TextInput label="Name" placeholder={`${periodLabel(level?.periodType)} ${sequence}`} value={name} onChange={(e) => setName(e.target.value)} error={error?.fieldError('name')} />
          <TextInput label="Starts" type="date" required value={startDate} onChange={(e) => setStart(e.target.value)} error={error?.fieldError('startDate')} />
          <TextInput label="Ends" type="date" required value={endDate} onChange={(e) => setEnd(e.target.value)} error={error?.fieldError('endDate')} />
        </div>
        <ErrorNotice error={create.error} shownFields={['sequence', 'name', 'startDate', 'endDate']} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={create.isPending} disabled={!level}>
            Add
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A new level, or a new name for one. How it runs is fixed at creation. */
function LevelDialog({
  open,
  level,
  onClose,
}: {
  open: boolean;
  level: Schemas['LevelOut'] | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ code: '', name: '', periodType: 'TERM', periodsPerYear: '3', sortOrder: '' });
  useEffect(() => {
    if (open) {
      setForm({
        code: level?.code ?? '',
        name: level?.name ?? '',
        periodType: level?.periodType ?? 'TERM',
        periodsPerYear: String(level?.periodsPerYear ?? 3),
        sortOrder: level ? String(level.sortOrder) : '',
      });
    }
  }, [open, level]);

  const save = useMutation({
    mutationFn: () =>
      level
        ? call(() =>
            api.PATCH('/api/v1/levels/{level_id}', {
              params: { path: { level_id: level.id } },
              body: { name: form.name.trim(), sortOrder: optionalNumber(form.sortOrder) },
            }),
          )
        : call(() =>
            api.POST('/api/v1/levels', {
              body: {
                code: form.code.trim(),
                name: form.name.trim(),
                periodType: form.periodType as 'TERM' | 'SEMESTER',
                periodsPerYear: Number(form.periodsPerYear),
                sortOrder: optionalNumber(form.sortOrder),
              },
            }),
          ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['levels'] });
      onClose();
    },
  });
  const error = save.error instanceof ApiError ? save.error : null;
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [name]: e.target.value }));
  const semesters = form.periodType === 'SEMESTER';

  return (
    <Dialog open={open} title={level ? `Rename ${level.name}` : 'Add a level'} onClose={onClose}>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {!level && (
          <TextInput label="Code" required placeholder="SHS" value={form.code} onChange={set('code')} error={error?.fieldError('code')} />
        )}
        <TextInput label="Name" required placeholder="Senior High School" value={form.name} onChange={set('name')} error={error?.fieldError('name')} />
        {!level && (
          <>
            <SelectInput
              label="Runs"
              value={form.periodType}
              onChange={(e) =>
                setForm((f) => ({ ...f, periodType: e.target.value, periodsPerYear: e.target.value === 'SEMESTER' ? '2' : '3' }))
              }
              hint="Cannot be changed later"
            >
              <option value="TERM">Terms</option>
              <option value="SEMESTER">Semesters</option>
            </SelectInput>
            <SelectInput label={semesters ? 'Semesters a year' : 'Terms a year'} value={form.periodsPerYear} onChange={set('periodsPerYear')} error={error?.fieldError('periodsPerYear')}>
              {Array.from({ length: semesters ? 3 : 6 }, (_, i) => String(i + 1)).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </SelectInput>
          </>
        )}
        <TextInput label="Order in lists" type="number" min={0} max={100} value={form.sortOrder} onChange={set('sortOrder')} error={error?.fieldError('sortOrder')} hint="Lower comes first" />
        <div className="sm:col-span-2">
          <ErrorNotice error={save.error} shownFields={Object.keys(form)} />
        </div>
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={save.isPending}>
            {level ? 'Save' : 'Add level'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function YearGroupDialog({
  open,
  level,
  yearGroups,
  onClose,
}: {
  open: boolean;
  level: Schemas['LevelOut'] | null;
  yearGroups: Schemas['YearGroupOut'][];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ ordinal: '1', code: '', name: '' });
  useEffect(() => {
    if (open && level) {
      const n = nextOrdinal(yearGroups, level.id);
      setForm({ ordinal: String(n), code: `${level.code}${n}`, name: `${level.code} ${n}` });
    }
  }, [open, level, yearGroups]);

  const create = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/year-groups', {
          body: { levelId: level?.id ?? '', ordinal: Number(form.ordinal), code: form.code.trim(), name: form.name.trim() },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['year-groups'] });
      onClose();
    },
  });
  const error = create.error instanceof ApiError ? create.error : null;
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [name]: e.target.value }));

  return (
    <Dialog open={open} title={`Add a year to ${level?.name ?? ''}`} onClose={onClose}>
      <form
        className="grid gap-4 sm:grid-cols-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <TextInput label="Year" type="number" min={1} max={12} required value={form.ordinal} onChange={set('ordinal')} error={error?.fieldError('ordinal')} hint="1 for the first" />
        <TextInput label="Code" required value={form.code} onChange={set('code')} error={error?.fieldError('code')} />
        <TextInput label="Name" required value={form.name} onChange={set('name')} error={error?.fieldError('name')} />
        <div className="sm:col-span-3">
          <ErrorNotice error={create.error} shownFields={Object.keys(form)} />
        </div>
        <div className="flex justify-end gap-2 sm:col-span-3">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={create.isPending}>
            Add year
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
