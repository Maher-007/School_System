import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { api, call, type Schemas } from '../../src/api/client';
import { ApiError } from '../../src/api/errors';
import { Dialog } from '../../src/components/Dialog';
import { StepUpPrompt, needsStepUp } from '../../src/components/StepUp';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorNotice,
  Loading,
  PageHeader,
  SelectInput,
  Table,
  TextInput,
  td,
  th,
} from '../../src/components/ui';
import { formatDateTime, humanise, score } from '../../src/lib/format';
import { STARTER_BANDS, bandProblem, bandsFrom, type BandRow } from '../lib/setup';
import { useLevels } from '../../src/lib/lookups';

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
  // null: closed. 'new': a new scale. A scale: a new version of it.
  const [editing, setEditing] = useState<Schemas['GradingScaleOut'] | 'new' | null>(null);

  return (
    <>
      <PageHeader
        title="Grading scales"
        description="How a score becomes a grade. A scale in use is never edited: a correction is a new version."
        actions={scales.data && <Button onClick={() => setEditing('new')}>New grading scale</Button>}
      />
      {scales.isPending && <Loading />}
      {needsStepUp(scales.error) ? (
        <StepUpPrompt
          reason="This page changes how scores become grades, so it checks it is really you."
          onConfirmed={() => void scales.refetch()}
        />
      ) : (
        <ErrorNotice error={scales.error} onRetry={() => scales.refetch()} />
      )}
      {scales.data && scales.data.data.length === 0 && <EmptyState title="No grading scales yet" />}
      <div className="space-y-6">
        {scales.data?.data.map((scale) => (
          <Card
            key={scale.id}
            title={`${scale.name} · version ${scale.version}`}
            actions={
              <span className="flex items-center gap-2">
                <Badge status={scale.status} />
                {scale.status === 'ACTIVE' && (
                  <Button variant="ghost" onClick={() => setEditing(scale)}>
                    New version
                  </Button>
                )}
              </span>
            }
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
      <ScaleDialog
        open={editing !== null}
        replacing={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
      />
    </>
  );
}

function ScaleDialog({
  open,
  replacing,
  onClose,
}: {
  open: boolean;
  replacing: Schemas['GradingScaleOut'] | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const levels = useLevels();
  const [form, setForm] = useState({
    name: '',
    levelId: '',
    scaleType: 'GRADE_BANDS',
    passMark: '40',
    scoreDecimals: '0',
    description: '',
  });
  const [bands, setBands] = useState<BandRow[]>(STARTER_BANDS);
  useEffect(() => {
    if (!open) return;
    setForm({
      name: replacing?.name ?? '',
      levelId: replacing?.levelId ?? '',
      scaleType: replacing?.scaleType ?? 'GRADE_BANDS',
      passMark: replacing ? String(replacing.passMark) : '40',
      scoreDecimals: replacing ? String(replacing.scoreDecimals) : '0',
      description: replacing?.description ?? '',
    });
    setBands(replacing ? bandsFrom(replacing) : STARTER_BANDS);
  }, [open, replacing]);

  const withPoints = form.scaleType === 'GRADE_POINTS';
  const problem = bandProblem(bands, withPoints);
  const create = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/grading-scales', {
          body: {
            name: form.name.trim(),
            levelId: form.levelId || null,
            scaleType: form.scaleType as 'GRADE_BANDS' | 'GRADE_POINTS',
            passMark: Number(form.passMark),
            scoreDecimals: Number(form.scoreDecimals),
            description: form.description.trim() || null,
            supersedesId: replacing?.id ?? null,
            bands: bands.map((b) => ({
              minScore: Number(b.minScore),
              gradeLabel: b.label.trim(),
              gradePoint: withPoints ? Number(b.point) : null,
              interpretation: b.meaning.trim() || null,
              isPass: b.pass,
            })),
          },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['grading-scales'] });
      onClose();
    },
  });
  const error = create.error instanceof ApiError ? create.error : null;
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [name]: e.target.value }));
  const update = (index: number, change: Partial<BandRow>) =>
    setBands((current) => current.map((row, i) => (i === index ? { ...row, ...change } : row)));

  return (
    <Dialog open={open} title={replacing ? `New version of ${replacing.name}` : 'New grading scale'} onClose={onClose} wide>
      {needsStepUp(create.error) ? (
        // The ten minutes ran out while the form was open: confirm, then send it again.
        <StepUpPrompt onConfirmed={() => create.mutate()} />
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          {replacing && (
            <p className="rounded-md bg-sky-50 p-3 text-sm text-sky-900 ring-1 ring-inset ring-sky-200">
              Version {replacing.version} is retired once this is saved. Grades already given keep the version they
              were given on; new grading uses this one.
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <TextInput label="Scale name" required value={form.name} onChange={set('name')} error={error?.fieldError('name')} />
            </div>
            <SelectInput label="For" value={form.levelId} onChange={set('levelId')}>
              <option value="">Any level</option>
              {levels.data?.data.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </SelectInput>
            <SelectInput label="Kind" value={form.scaleType} disabled={replacing !== null} onChange={set('scaleType')}>
              <option value="GRADE_BANDS">Grades only</option>
              <option value="GRADE_POINTS">Grades and grade points (GPA)</option>
            </SelectInput>
            <TextInput
              label="Pass mark"
              type="number"
              min={0}
              max={100}
              required
              value={form.passMark}
              onChange={set('passMark')}
              error={error?.fieldError('passMark')}
            />
            <SelectInput label="Decimal places in totals" value={form.scoreDecimals} onChange={set('scoreDecimals')}>
              <option value="0">None (78)</option>
              <option value="1">One (78.5)</option>
              <option value="2">Two (78.25)</option>
            </SelectInput>
          </div>
          <TextInput label="Description" value={form.description} onChange={set('description')} />

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-slate-700">Bands, highest first</legend>
            {bands.map((band, i) => (
              <fieldset key={i} className="grid grid-cols-2 items-end gap-2 border-b border-slate-100 pb-2 sm:grid-cols-12 sm:border-0 sm:pb-0">
                <legend className="sr-only">Band {i + 1}</legend>
                <div className="sm:col-span-2">
                  <TextInput
                    label="From"
                    hideLabel={i > 0}
                    type="number"
                    min={0}
                    max={100}
                    step="any"
                    required
                    value={band.minScore}
                    onChange={(e) => update(i, { minScore: e.target.value })}
                  />
                </div>
                <div className="sm:col-span-2">
                  <TextInput label="Grade" hideLabel={i > 0} required value={band.label} onChange={(e) => update(i, { label: e.target.value })} />
                </div>
                <div className={`col-span-2 ${withPoints ? 'sm:col-span-3' : 'sm:col-span-5'}`}>
                  <TextInput label="Meaning" hideLabel={i > 0} value={band.meaning} onChange={(e) => update(i, { meaning: e.target.value })} />
                </div>
                {withPoints && (
                  <div className="sm:col-span-2">
                    <TextInput
                      label="Points"
                      hideLabel={i > 0}
                      type="number"
                      min={0}
                      max={5}
                      step="any"
                      required
                      value={band.point}
                      onChange={(e) => update(i, { point: e.target.value })}
                    />
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 pb-2 sm:col-span-3">
                  <Checkbox label="Pass" checked={band.pass} onChange={(e) => update(i, { pass: e.target.checked })} />
                  {bands.length > 2 && (
                    <Button
                      variant="dangerGhost"
                      className="px-2"
                      aria-label={`Remove band ${band.label || i + 1}`}
                      onClick={() => setBands((b) => b.filter((_, j) => j !== i))}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              </fieldset>
            ))}
            <Button
              variant="secondary"
              disabled={bands.length >= 20}
              onClick={() => setBands((b) => [...b, { minScore: '', label: '', meaning: '', point: '', pass: true }])}
            >
              Add a band
            </Button>
          </fieldset>

          {problem && <p className="text-sm font-medium text-amber-800">{problem}</p>}
          <ErrorNotice error={create.error} shownFields={['name', 'passMark']} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" busy={create.isPending} disabled={problem !== null}>
              {replacing ? 'Save new version' : 'Create scale'}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
