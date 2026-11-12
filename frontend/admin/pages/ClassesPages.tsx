import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDeferredValue, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, call, type Schemas } from '../../src/api/client';
import { ApiError } from '../../src/api/errors';
import { Dialog } from '../../src/components/Dialog';
import {
  Button,
  Card,
  Checkbox,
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
import { formatDate, fullName } from '../../src/lib/format';
import { optionalNumber } from '../lib/setup';
import { defaultYear, staffLabel, useActiveStaff, useClasses, useLevels, useYearGroups, useYears } from '../../src/lib/lookups';

type ClassGroup = Schemas['ClassGroupOut'];

export function ClassesPage() {
  const years = useYears();
  const levels = useLevels();
  const staff = useActiveStaff();
  const [yearId, setYearId] = useState('');
  const [adding, setAdding] = useState(false);
  const shownYearId = yearId || defaultYear(years.data?.data)?.id || '';
  const classes = useClasses(shownYearId);
  const levelName = (id: string) => levels.data?.data.find((l) => l.id === id)?.name ?? '—';
  const teacherName = (id: string | null | undefined) => {
    const member = staff.data?.data.find((s) => s.userId === id);
    return member ? `${member.firstName} ${member.lastName}` : '—';
  };

  return (
    <>
      <PageHeader
        title="Classes"
        description="Each class and who is in it this year."
        actions={
          <Button disabled={!shownYearId} onClick={() => setAdding(true)}>
            Add a class
          </Button>
        }
      />
      <Card>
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
        {(years.isPending || (classes.isPending && shownYearId)) && <Loading />}
        <ErrorNotice error={years.error ?? classes.error} />
        {years.data && years.data.data.length === 0 && (
          <EmptyState title="No academic years yet">
            Add one in{' '}
            <Link to="/academic" className="font-semibold text-brand-700 underline">
              Years and terms
            </Link>{' '}
            first.
          </EmptyState>
        )}
        {classes.data && classes.data.data.length === 0 && <EmptyState title="No classes in this year yet" />}
        {classes.data && classes.data.data.length > 0 && (
          <Table
            head={
              <tr>
                <th className={th}>Code</th>
                <th className={th}>Class</th>
                <th className={th}>Level</th>
                <th className={th}>Class teacher</th>
                <th className={th}>Capacity</th>
              </tr>
            }
          >
            {classes.data.data.map((c) => (
              <tr key={c.id} className="hover:bg-slate-50">
                <td className={`${td} font-mono text-xs`}>{c.code}</td>
                <td className={td}>
                  <Link to={`/classes/${c.id}`} className="font-medium text-brand-700 hover:underline">
                    {c.name}
                  </Link>
                </td>
                <td className={td}>{levelName(c.levelId)}</td>
                <td className={td}>{teacherName(c.classTeacherUserId)}</td>
                <td className={td}>{c.capacity ?? '—'}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <ClassDialog
        open={adding}
        yearId={shownYearId}
        group={null}
        onClose={() => setAdding(false)}
      />
    </>
  );
}

export function ClassDetailPage() {
  const { classGroupId = '' } = useParams();
  const staff = useActiveStaff();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const group = useQuery({
    queryKey: ['class-groups', 'one', classGroupId],
    queryFn: () =>
      call(() => api.GET('/api/v1/class-groups/{class_group_id}', { params: { path: { class_group_id: classGroupId } } })),
    retry: false,
  });
  const members = useQuery({
    queryKey: ['class-groups', classGroupId, 'members'],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/class-groups/{class_group_id}/enrollments', {
          params: { path: { class_group_id: classGroupId } },
        }),
      ),
    retry: false,
  });

  if (group.error instanceof ApiError && group.error.status === 404) {
    return <EmptyState title="That class could not be found"><Link to="/classes" className="font-semibold text-brand-700 underline">Back to classes</Link></EmptyState>;
  }
  const teacher = staff.data?.data.find((s) => s.userId === group.data?.classTeacherUserId);
  const details = group.data && [
    group.data.code,
    group.data.capacity ? `up to ${group.data.capacity} pupils` : null,
    teacher ? `class teacher ${teacher.firstName} ${teacher.lastName}` : 'no class teacher',
  ];

  return (
    <>
      <Link to="/classes" className="mb-4 inline-block text-sm font-semibold text-brand-700">← Classes</Link>
      <PageHeader
        title={group.data?.name ?? 'Class'}
        description={details ? details.filter(Boolean).join(' · ') : undefined}
        actions={
          group.data && (
            <>
              <Button variant="secondary" onClick={() => setEditing(true)}>
                Edit class
              </Button>
              <Button onClick={() => setAdding(true)}>Add pupils</Button>
            </>
          )
        }
      />
      {notice && (
        <div className="mb-4">
          <SuccessNotice>{notice}</SuccessNotice>
        </div>
      )}
      <Card title={members.data ? `Pupils (${members.data.data.length})` : 'Pupils'}>
        {members.isPending && <Loading />}
        <ErrorNotice error={members.error} onRetry={() => members.refetch()} />
        {members.data && members.data.data.length === 0 && <EmptyState title="Nobody is in this class yet" />}
        {members.data && members.data.data.length > 0 && (
          <Table
            head={
              <tr>
                <th className={th}>Admission no.</th>
                <th className={th}>Name</th>
                <th className={th}>Joined</th>
              </tr>
            }
          >
            {members.data.data.map((m) => (
              <tr key={m.studentId}>
                <td className={`${td} font-mono text-xs`}>{m.admissionNumber}</td>
                <td className={td}>
                  <Link to={`/students/${m.studentId}`} className="font-medium text-brand-700 hover:underline">
                    {fullName(m)}
                  </Link>
                </td>
                <td className={td}>{formatDate(m.startDate)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {group.data && (
        <>
          <ClassDialog open={editing} yearId={group.data.academicYearId} group={group.data} onClose={() => setEditing(false)} />
          <AddToClassDialog
            open={adding}
            group={group.data}
            members={new Set(members.data?.data.map((m) => m.studentId) ?? [])}
            onClose={() => setAdding(false)}
            onAdded={setNotice}
          />
        </>
      )}
    </>
  );
}

/** A new class in a year, or changes to one. Its level comes from its year group. */
function ClassDialog({
  open,
  yearId,
  group,
  onClose,
}: {
  open: boolean;
  yearId: string;
  group: ClassGroup | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const levels = useLevels();
  const yearGroups = useYearGroups();
  const staff = useActiveStaff();
  const [form, setForm] = useState({ yearGroupId: '', code: '', name: '', classTeacherUserId: '', capacity: '' });
  useEffect(() => {
    if (open) {
      setForm({
        yearGroupId: group?.yearGroupId ?? '',
        code: group?.code ?? '',
        name: group?.name ?? '',
        classTeacherUserId: group?.classTeacherUserId ?? '',
        capacity: group?.capacity ? String(group.capacity) : '',
      });
    }
  }, [open, group]);
  const groups = yearGroups.data?.data ?? [];
  const yearGroupId = form.yearGroupId || groups[0]?.id || '';
  const levelName = (id: string) => levels.data?.data.find((l) => l.id === id)?.name ?? '';

  const save = useMutation({
    mutationFn: () => {
      const shared = {
        name: form.name.trim(),
        classTeacherUserId: form.classTeacherUserId || null,
        capacity: optionalNumber(form.capacity),
      };
      return group
        ? call(() =>
            api.PATCH('/api/v1/class-groups/{class_group_id}', {
              params: { path: { class_group_id: group.id } },
              body: shared,
            }),
          )
        : call(() =>
            api.POST('/api/v1/class-groups', {
              body: { ...shared, academicYearId: yearId, yearGroupId, code: form.code.trim() },
            }),
          );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['class-groups'] });
      onClose();
    },
  });
  const error = save.error instanceof ApiError ? save.error : null;
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [name]: e.target.value }));

  return (
    <Dialog open={open} title={group ? `Edit ${group.name}` : 'Add a class'} onClose={onClose}>
      {!group && yearGroups.data && groups.length === 0 ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            A class belongs to a year of a level, like JHS 1, and no level has its years set up yet. Add them in{' '}
            <Link to="/academic" className="font-semibold text-brand-700 underline">
              Years and terms
            </Link>
            .
          </p>
          <div className="flex justify-end">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {!group && (
            <>
              <SelectInput label="Year group" value={yearGroupId} onChange={set('yearGroupId')} error={error?.fieldError('yearGroupId')}>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} · {levelName(g.levelId)}
                  </option>
                ))}
              </SelectInput>
              <TextInput label="Code" required placeholder="1A" value={form.code} onChange={set('code')} error={error?.fieldError('code')} hint="Unique in the year" />
            </>
          )}
          <TextInput label="Name" required placeholder="JHS 1A" value={form.name} onChange={set('name')} error={error?.fieldError('name')} />
          <TextInput label="Capacity" type="number" min={1} max={500} value={form.capacity} onChange={set('capacity')} error={error?.fieldError('capacity')} hint="Leave empty for no limit" />
          <div className="sm:col-span-2">
            <SelectInput label="Class teacher" value={form.classTeacherUserId} onChange={set('classTeacherUserId')} error={error?.fieldError('classTeacherUserId')} hint="Sees the whole class: registers and report cards">
              <option value="">No class teacher</option>
              {staff.data?.data.map((s) => (
                <option key={s.userId} value={s.userId}>
                  {staffLabel(s)}
                </option>
              ))}
            </SelectInput>
          </div>
          <div className="sm:col-span-2">
            <ErrorNotice error={save.error} shownFields={Object.keys(form)} />
          </div>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" busy={save.isPending} disabled={!group && !yearGroupId}>
              {group ? 'Save' : 'Add class'}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** Pupils at the class's level. One already in another class moves across. */
function AddToClassDialog({
  open,
  group,
  members,
  onClose,
  onAdded,
}: {
  open: boolean;
  group: ClassGroup;
  members: Set<string>;
  onClose: () => void;
  onAdded: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const deferred = useDeferredValue(search.trim());
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [startDate, setStartDate] = useState('');
  useEffect(() => {
    if (open) {
      setSearch('');
      setPicked(new Set());
      setStartDate(new Date().toISOString().slice(0, 10));
    }
  }, [open]);

  const pupils = useQuery({
    queryKey: ['students', { search: deferred, levelId: group.levelId, status: 'ACTIVE' }],
    enabled: open,
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/students', {
          params: { query: { levelId: group.levelId, status: 'ACTIVE', search: deferred || undefined, limit: 100 } },
        }),
      ),
  });
  const choices = (pupils.data?.data ?? []).filter((p) => !members.has(p.id));

  const add = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/class-groups/{class_group_id}/enrollments', {
          params: { path: { class_group_id: group.id } },
          body: { studentIds: [...picked], startDate: startDate || null },
        }),
      ),
    onSuccess: (result) => {
      const moved = result.transferred ? `, ${result.transferred} moved from another class` : '';
      onAdded(`${result.added + result.transferred} added to ${group.name}${moved}.`);
      void queryClient.invalidateQueries({ queryKey: ['class-groups'] });
      onClose();
    },
  });
  const toggle = (id: string, on: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <Dialog open={open} title={`Add pupils to ${group.name}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <TextInput label="Search" type="search" placeholder="Name or admission number" value={search} onChange={(e) => setSearch(e.target.value)} />
        {pupils.isPending && <Loading />}
        <ErrorNotice error={pupils.error} />
        {pupils.data && choices.length === 0 && (
          <p className="text-sm text-slate-600">
            {deferred ? 'Nobody at this level matches that.' : 'Every pupil at this level is already in this class.'}
          </p>
        )}
        {choices.length > 0 && (
          <fieldset className="max-h-72 space-y-2 overflow-y-auto rounded-md p-3 ring-1 ring-inset ring-slate-200">
            <legend className="sr-only">Pupils</legend>
            {choices.map((p) => (
              <Checkbox
                key={p.id}
                label={`${fullName(p)} · ${p.admissionNumber}`}
                checked={picked.has(p.id)}
                onChange={(e) => toggle(p.id, e.target.checked)}
              />
            ))}
          </fieldset>
        )}
        <TextInput label="In the class from" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} hint="A pupil moving from another class leaves it on this date" />
        <ErrorNotice error={add.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={add.isPending} disabled={picked.size === 0}>
            Add {picked.size} {picked.size === 1 ? 'pupil' : 'pupils'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
