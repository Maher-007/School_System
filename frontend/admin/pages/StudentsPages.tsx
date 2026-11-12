import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDeferredValue, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, call, type Schemas } from '../../src/api/client';
import { ApiError } from '../../src/api/errors';
import { useCan } from '../../src/auth/AuthProvider';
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
  SuccessNotice,
  Table,
  TextArea,
  TextInput,
  td,
  th,
} from '../../src/components/ui';
import { formatDate, fullName, humanise } from '../../src/lib/format';

function useLevels() {
  return useQuery({ queryKey: ['levels'], queryFn: () => call(() => api.GET('/api/v1/levels')) });
}

const STATUSES = ['ACTIVE', 'SUSPENDED', 'DEFERRED', 'WITHDRAWN', 'TRANSFERRED_OUT', 'GRADUATED'] as const;

// ── The list ────────────────────────────────────────────────────────────────

export function StudentsPage() {
  const [search, setSearch] = useState('');
  const [levelId, setLevelId] = useState('');
  const [adding, setAdding] = useState(false);
  const deferredSearch = useDeferredValue(search.trim());
  const levels = useLevels();
  const levelName = (id: string) => levels.data?.data.find((l) => l.id === id)?.name ?? '—';

  const students = useQuery({
    queryKey: ['students', { search: deferredSearch, levelId }],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/students', {
          params: { query: { search: deferredSearch || undefined, levelId: levelId || undefined, limit: 100 } },
        }),
      ),
    placeholderData: (previous) => previous,
  });

  return (
    <>
      <PageHeader
        title="Pupils"
        description="Search by name or admission number."
        actions={<Button onClick={() => setAdding(true)}>Admit a pupil</Button>}
      />

      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <TextInput
              label="Search"
              type="search"
              placeholder="Name or admission number"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <SelectInput label="Level" value={levelId} onChange={(e) => setLevelId(e.target.value)}>
            <option value="">All levels</option>
            {levels.data?.data.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </SelectInput>
        </div>

        {students.isPending && <Loading />}
        <ErrorNotice error={students.error} onRetry={() => students.refetch()} />
        {students.data && students.data.data.length === 0 && (
          <EmptyState title="No pupils found">
            {search ? 'Try a shorter search, or check the spelling.' : 'Admit a pupil to get started.'}
          </EmptyState>
        )}
        {students.data && students.data.data.length > 0 && (
          <Table
            head={
              <tr>
                <th className={th}>Admission no.</th>
                <th className={th}>Name</th>
                <th className={th}>Level</th>
                <th className={th}>Admitted</th>
                <th className={th}>Status</th>
              </tr>
            }
          >
            {students.data.data.map((s) => (
              <tr key={s.id} className="hover:bg-slate-50">
                <td className={`${td} font-mono text-xs`}>{s.admissionNumber}</td>
                <td className={td}>
                  <Link to={`/students/${s.id}`} className="font-medium text-brand-700 hover:underline">
                    {fullName(s)}
                  </Link>
                </td>
                <td className={td}>{levelName(s.currentLevelId)}</td>
                <td className={td}>{formatDate(s.admissionDate)}</td>
                <td className={td}>
                  <Badge status={s.status} />
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <AdmitDialog open={adding} levels={levels.data?.data ?? []} onClose={() => setAdding(false)} />
    </>
  );
}

// ── Admitting a pupil ───────────────────────────────────────────────────────

function AdmitDialog({
  open,
  levels,
  onClose,
}: {
  open: boolean;
  levels: Schemas['LevelOut'][];
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const blank = {
    firstName: '',
    middleName: '',
    lastName: '',
    admissionNumber: '',
    currentLevelId: '',
    admissionDate: new Date().toISOString().slice(0, 10),
    dateOfBirth: '',
    gender: '',
    boardingStatus: 'DAY',
  };
  const [form, setForm] = useState(blank);
  // A fresh form each time the dialog opens. (`blank` is left out of the
  // dependencies on purpose: it is a new object every render.)
  useEffect(() => {
    if (open) setForm({ ...blank, currentLevelId: levels[0]?.id ?? '' });
  }, [open, levels]);

  const admit = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/students', {
          body: {
            firstName: form.firstName.trim(),
            middleName: form.middleName.trim() || null,
            lastName: form.lastName.trim(),
            admissionNumber: form.admissionNumber.trim(),
            currentLevelId: form.currentLevelId,
            admissionDate: form.admissionDate,
            dateOfBirth: form.dateOfBirth || null,
            gender: (form.gender || null) as Schemas['CreateStudent']['gender'],
            boardingStatus: form.boardingStatus as 'DAY' | 'BOARDER',
          },
        }),
      ),
    onSuccess: (student) => {
      void queryClient.invalidateQueries({ queryKey: ['students'] });
      onClose();
      navigate(`/students/${student.id}`);
    },
  });

  const error = admit.error instanceof ApiError ? admit.error : null;
  const field = (name: keyof typeof form) => ({
    value: form[name],
    onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [name]: e.target.value })),
    error: error?.fieldError(name),
  });

  return (
    <Dialog open={open} title="Admit a pupil" onClose={onClose}>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          admit.mutate();
        }}
      >
        <TextInput label="First name" required {...field('firstName')} />
        <TextInput label="Last name" required {...field('lastName')} />
        <TextInput label="Middle name" {...field('middleName')} />
        <TextInput label="Admission number" required {...field('admissionNumber')} hint="Also the pupil’s sign-in name" />
        <SelectInput label="Level" required {...field('currentLevelId')}>
          {levels.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectInput>
        <TextInput label="Admitted on" type="date" required {...field('admissionDate')} />
        <TextInput label="Date of birth" type="date" {...field('dateOfBirth')} />
        <SelectInput label="Gender" {...field('gender')}>
          <option value="">Not given</option>
          <option value="FEMALE">Female</option>
          <option value="MALE">Male</option>
          <option value="OTHER">Other</option>
          <option value="UNDISCLOSED">Prefers not to say</option>
        </SelectInput>
        <SelectInput label="Boarding" {...field('boardingStatus')}>
          <option value="DAY">Day pupil</option>
          <option value="BOARDER">Boarder</option>
        </SelectInput>
        {admit.error !== null && (
          <div className="sm:col-span-2">
            <ErrorNotice error={admit.error} shownFields={Object.keys(form)} />
          </div>
        )}
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={admit.isPending}>
            Admit pupil
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ── One pupil ───────────────────────────────────────────────────────────────

export function StudentDetailPage() {
  const { studentId = '' } = useParams();
  const queryClient = useQueryClient();
  const can = useCan();
  const levels = useLevels();
  const student = useQuery({
    queryKey: ['students', studentId],
    queryFn: () =>
      call(() => api.GET('/api/v1/students/{student_id}', { params: { path: { student_id: studentId } } })),
    retry: false,
  });

  const [form, setForm] = useState({
    currentLevelId: '',
    boardingStatus: 'DAY',
    status: 'ACTIVE',
    exitDate: '',
    homeAddress: '',
    previousSchool: '',
  });
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const s = student.data;
    if (s) {
      setForm({
        currentLevelId: s.currentLevelId,
        boardingStatus: s.boardingStatus,
        status: s.status,
        exitDate: s.exitDate ?? '',
        homeAddress: s.homeAddress ?? '',
        previousSchool: s.previousSchool ?? '',
      });
    }
  }, [student.data]);

  const update = useMutation({
    mutationFn: () => {
      const s = student.data;
      // Only what changed: the API treats an empty update as a mistake.
      const body: Schemas['UpdateStudent'] = {};
      if (s && form.currentLevelId !== s.currentLevelId) body.currentLevelId = form.currentLevelId;
      if (s && form.boardingStatus !== s.boardingStatus) body.boardingStatus = form.boardingStatus as 'DAY' | 'BOARDER';
      if (s && form.status !== s.status) body.status = form.status as (typeof STATUSES)[number];
      if (s && form.exitDate !== (s.exitDate ?? '') && form.exitDate) body.exitDate = form.exitDate;
      if (s && form.homeAddress !== (s.homeAddress ?? '')) body.homeAddress = form.homeAddress;
      if (s && form.previousSchool !== (s.previousSchool ?? '')) body.previousSchool = form.previousSchool;
      return call(() =>
        api.PATCH('/api/v1/students/{student_id}', { params: { path: { student_id: studentId } }, body }),
      );
    },
    onSuccess: () => {
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ['students'] });
    },
  });

  if (student.isPending) return <Loading />;
  if (student.error instanceof ApiError && student.error.status === 404) {
    return <EmptyState title="That pupil could not be found"><Link to="/students" className="font-semibold text-brand-700 underline">Back to pupils</Link></EmptyState>;
  }
  if (student.error) return <ErrorNotice error={student.error} onRetry={() => student.refetch()} />;

  const s = student.data;
  const leaving = form.status !== 'ACTIVE';
  const error = update.error instanceof ApiError ? update.error : null;
  const set = (name: keyof typeof form) => ({
    value: form[name],
    onChange: (e: { target: { value: string } }) => {
      setSaved(false);
      setForm((f) => ({ ...f, [name]: e.target.value }));
    },
    error: error?.fieldError(name),
  });

  return (
    <>
      <Link to="/students" className="mb-4 inline-block text-sm font-semibold text-brand-700">← Pupils</Link>
      <PageHeader
        title={[s.firstName, s.middleName, s.lastName].filter(Boolean).join(' ')}
        description={`${s.admissionNumber} · admitted ${formatDate(s.admissionDate)}`}
        actions={
          <>
            {can('fees.read') && (
              <Link to={`/fees/pupils/${s.id}`} className="text-sm font-semibold text-brand-700">
                Fees account
              </Link>
            )}
            <Badge status={s.status} />
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Details">
          <dl className="space-y-3 text-sm">
            <Detail label="Date of birth" value={formatDate(s.dateOfBirth)} />
            <Detail label="Gender" value={humanise(s.gender)} />
            <Detail label="Boarding" value={s.boardingStatus === 'BOARDER' ? 'Boarder' : 'Day pupil'} />
            {s.exitDate && <Detail label="Left on" value={formatDate(s.exitDate)} />}
          </dl>
        </Card>

        <Card title="Update record" className="lg:col-span-2">
          <form
            className="grid gap-4 sm:grid-cols-2"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              update.mutate();
            }}
          >
            <SelectInput label="Level" {...set('currentLevelId')}>
              {levels.data?.data.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </SelectInput>
            <SelectInput label="Boarding" {...set('boardingStatus')}>
              <option value="DAY">Day pupil</option>
              <option value="BOARDER">Boarder</option>
            </SelectInput>
            <SelectInput label="Status" {...set('status')}>
              {STATUSES.map((status) => (
                <option key={status} value={status}>
                  {humanise(status)}
                </option>
              ))}
            </SelectInput>
            {leaving && (
              <TextInput
                label="Date the pupil left"
                type="date"
                required
                {...set('exitDate')}
                hint="Needed for any status other than active"
              />
            )}
            <div className="sm:col-span-2">
              <TextArea label="Home address" rows={2} maxLength={300} {...set('homeAddress')} />
            </div>
            <div className="sm:col-span-2">
              <TextInput label="Previous school" maxLength={160} {...set('previousSchool')} />
            </div>
            <div className="space-y-3 sm:col-span-2">
              {saved && <SuccessNotice>Saved.</SuccessNotice>}
              <ErrorNotice error={update.error} shownFields={Object.keys(form)} />
              <Button type="submit" busy={update.isPending}>
                Save changes
              </Button>
            </div>
          </form>
        </Card>
      </div>

      <Guardians studentId={s.id} />
    </>
  );
}

/**
 * Who is linked to the pupil, and which of them may pay online (decision E4:
 * only the guardians the school flags). Linking parents comes with sign-up.
 */
function Guardians({ studentId }: { studentId: string }) {
  const can = useCan();
  const queryClient = useQueryClient();
  const guardians = useQuery({
    queryKey: ['students', studentId, 'guardians'],
    queryFn: () =>
      call(() => api.GET('/api/v1/students/{student_id}/guardians', { params: { path: { student_id: studentId } } })),
  });
  const change = useMutation({
    mutationFn: (g: { id: string; canMakePayments: boolean }) =>
      call(() =>
        api.PATCH('/api/v1/student-guardians/{link_id}', {
          params: { path: { link_id: g.id } },
          body: { canMakePayments: g.canMakePayments },
        }),
      ),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['students', studentId, 'guardians'] }),
  });
  return (
    <div className="mt-6">
      <Card title="Guardians">
        {guardians.isPending && <Loading />}
        <ErrorNotice error={guardians.error ?? change.error} onRetry={() => guardians.refetch()} />
        {guardians.data && guardians.data.data.length === 0 && (
          <p className="text-sm text-slate-600">No guardian is linked to this pupil yet.</p>
        )}
        <ul className="divide-y divide-slate-100">
          {guardians.data?.data.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <div>
                <p className="text-sm font-medium text-slate-900">
                  {g.firstName} {g.lastName}{' '}
                  <span className="font-normal text-slate-600">
                    · {humanise(g.relationship)}
                    {g.isPrimary ? ' · primary' : ''}
                  </span>{' '}
                  {g.status !== 'ACTIVE' && <Badge status={g.status} />}
                </p>
                <p className="text-xs text-slate-600">{[g.mobileE164, g.email].filter(Boolean).join(' · ')}</p>
              </div>
              {can('guardian_links.approve') ? (
                <Checkbox
                  label="May pay online"
                  checked={g.canMakePayments}
                  disabled={change.isPending}
                  onChange={(e) => change.mutate({ id: g.id, canMakePayments: e.target.checked })}
                />
              ) : (
                <span className="text-xs text-slate-600">{g.canMakePayments ? 'May pay online' : 'Does not pay online'}</span>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-slate-500">{label}</dt>
      <dd className="text-right font-medium text-slate-900">{value}</dd>
    </div>
  );
}
