/**
 * Marking schemes: the parts a subject is marked in and what each is worth.
 *
 * Nothing about 30/70 is built in. A scheme is whatever parts the school
 * uses, with weights that add up to exactly 100%, and it is chosen per
 * subject on the subject's page.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { api, call } from '../../src/api/client';
import { ApiError } from '../../src/api/errors';
import { Dialog } from '../../src/components/Dialog';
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
  TextInput,
} from '../../src/components/ui';
import { STARTER_COMPONENTS, weightTotal, type ComponentRow } from '../lib/setup';
import { useCourses, useLevels } from '../../src/lib/lookups';
import { ComponentsTable } from './SubjectsPages';

export function MarkingSchemesPage() {
  const levels = useLevels();
  const courses = useCourses();
  const [creating, setCreating] = useState(false);
  const schemes = useQuery({
    queryKey: ['assessment-schemes'],
    queryFn: () => call(() => api.GET('/api/v1/assessment-schemes')),
  });
  const levelName = (id: string | null) => (id ? (levels.data?.data.find((l) => l.id === id)?.name ?? 'One level') : null);
  const courseName = (id: string | null) => (id ? (courses.data?.data.find((c) => c.id === id)?.name ?? 'One subject') : null);

  return (
    <>
      <PageHeader
        title="Marking schemes"
        description="The parts a subject is marked in, and what each part is worth. Choose one for each subject on its page."
        actions={<Button onClick={() => setCreating(true)}>New marking scheme</Button>}
      />
      {schemes.isPending && <Loading />}
      <ErrorNotice error={schemes.error} onRetry={() => schemes.refetch()} />
      {schemes.data && schemes.data.data.length === 0 && (
        <EmptyState title="No marking schemes yet">Create one before setting how a subject is marked.</EmptyState>
      )}
      <div className="space-y-6">
        {schemes.data?.data.map((s) => (
          <Card
            key={s.id}
            title={s.name}
            actions={
              <span className="flex gap-2">
                {s.isDefault && <Badge status="OPEN">Default</Badge>}
                <Badge status={s.status} />
              </span>
            }
          >
            <p className="mb-3 text-sm text-slate-600">
              {[courseName(s.courseId), levelName(s.levelId)].filter(Boolean).join(' · ') || 'Any level, any subject'}
            </p>
            <ComponentsTable scheme={s} />
          </Card>
        ))}
      </div>
      <SchemeDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

function SchemeDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const levels = useLevels();
  const [name, setName] = useState('');
  const [levelId, setLevelId] = useState('');
  const [courseId, setCourseId] = useState('');
  const [isDefault, setDefault] = useState(false);
  const [rows, setRows] = useState<ComponentRow[]>(STARTER_COMPONENTS);
  const courses = useCourses(levelId || undefined);
  useEffect(() => {
    if (!open) return;
    setName('');
    setLevelId('');
    setCourseId('');
    setDefault(false);
    setRows(STARTER_COMPONENTS);
  }, [open]);

  const total = weightTotal(rows);
  const create = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/assessment-schemes', {
          body: {
            name: name.trim(),
            levelId: levelId || null,
            courseId: (levelId && courseId) || null,
            isDefault,
            components: rows.map((r) => ({
              code: r.code.trim(),
              name: r.name.trim(),
              componentGroup: r.group,
              weightPercent: Number(r.weight),
              maxRawScore: Number(r.outOf),
              isRequired: r.required,
            })),
          },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['assessment-schemes'] });
      onClose();
    },
  });
  const error = create.error instanceof ApiError ? create.error : null;
  const update = (index: number, change: Partial<ComponentRow>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...change } : row)));

  return (
    <Dialog open={open} title="New marking scheme" onClose={onClose} wide>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <TextInput label="Scheme name" required placeholder="JHS 30/70" value={name} onChange={(e) => setName(e.target.value)} error={error?.fieldError('name')} />
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectInput
            label="For"
            value={levelId}
            onChange={(e) => {
              setLevelId(e.target.value);
              setCourseId('');
            }}
          >
            <option value="">Any level</option>
            {levels.data?.data.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </SelectInput>
          <SelectInput label="Subject" value={courseId} disabled={!levelId} onChange={(e) => setCourseId(e.target.value)}>
            <option value="">Any subject</option>
            {levelId &&
              courses.data?.data.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </SelectInput>
        </div>
        <Checkbox
          label="The default scheme"
          hint="Only one default for each level and subject"
          checked={isDefault}
          onChange={(e) => setDefault(e.target.checked)}
        />

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-slate-700">Parts</legend>
          {rows.map((row, i) => (
            <fieldset key={i} className="grid grid-cols-2 gap-2 rounded-md p-3 ring-1 ring-inset ring-slate-200 sm:grid-cols-6">
              <legend className="sr-only">Part {i + 1}</legend>
              <TextInput label="Code" required value={row.code} onChange={(e) => update(i, { code: e.target.value })} />
              <div className="col-span-2 sm:col-span-2">
                <TextInput label="Name" required value={row.name} onChange={(e) => update(i, { name: e.target.value })} />
              </div>
              <SelectInput label="Kind" value={row.group} onChange={(e) => update(i, { group: e.target.value as ComponentRow['group'] })}>
                <option value="CONTINUOUS_ASSESSMENT">Class work</option>
                <option value="EXAMINATION">Exam</option>
              </SelectInput>
              <TextInput label="Worth (%)" type="number" min={0.01} max={100} step={0.01} required value={row.weight} onChange={(e) => update(i, { weight: e.target.value })} />
              <TextInput label="Out of" type="number" min={1} max={1000} step={0.5} required value={row.outOf} onChange={(e) => update(i, { outOf: e.target.value })} />
              <div className="col-span-2 flex items-center justify-between sm:col-span-6">
                <Checkbox label="Every pupil must have a mark" checked={row.required} onChange={(e) => update(i, { required: e.target.checked })} />
                {rows.length > 1 && (
                  <Button variant="dangerGhost" onClick={() => setRows((r) => r.filter((_, j) => j !== i))}>
                    Remove
                  </Button>
                )}
              </div>
            </fieldset>
          ))}
          <div className="flex items-center justify-between">
            <Button
              variant="secondary"
              disabled={rows.length >= 20}
              onClick={() =>
                setRows((r) => [...r, { code: '', name: '', group: 'CONTINUOUS_ASSESSMENT', weight: '', outOf: '', required: true }])
              }
            >
              Add a part
            </Button>
            <p className={`text-sm font-semibold ${total === 100 ? 'text-emerald-700' : 'text-amber-700'}`} aria-live="polite">
              Worth {total}% in all{total === 100 ? '' : ' — must be 100%'}
            </p>
          </div>
        </fieldset>

        <ErrorNotice error={create.error} shownFields={['name']} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={create.isPending} disabled={total !== 100}>
            Create scheme
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
