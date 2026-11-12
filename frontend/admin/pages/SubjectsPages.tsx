/**
 * Subjects: the catalogue, what is taught each term, and one subject in
 * full — who teaches it, who takes it, and how it is marked.
 *
 * This is the setup a term needs before a teacher can take a register or
 * enter a mark. Assigning a teacher is what gives them the subject; setting
 * the marking is what opens the marks grid.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, call, type Schemas } from '../../src/api/client';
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
  SuccessNotice,
  Table,
  TextInput,
  td,
  th,
} from '../../src/components/ui';
import { formatDate, fullName, score } from '../../src/lib/format';
import { optionalNumber, scalesFor, schemesFor } from '../lib/setup';
import {
  defaultYear,
  staffLabel,
  useActiveStaff,
  useAllPeriods,
  useClasses,
  useCourses,
  useLevels,
  usePeriods,
  useYears,
} from '../../src/lib/lookups';
import { useCan } from '../../src/auth/AuthProvider';
import { TimetablingCard } from './timetable/TimetablingCard';

type Offering = Schemas['OfferingSummaryOut'];
type Period = Schemas['AcademicPeriodOut'];
type Level = Schemas['LevelOut'];
type Course = Schemas['CourseOut'];

const TEACHER_ROLES: Record<string, string> = {
  LEAD: 'Lead teacher',
  CO_TEACHER: 'Co-teacher',
  ASSISTANT: 'Assistant',
};

function teacherNames(offering: Offering): string {
  return offering.teachers.map((t) => `${t.firstName} ${t.lastName}`).join(', ');
}

// ── The list: this term, and the catalogue ──────────────────────────────────

export function SubjectsPage() {
  const years = useYears();
  const levels = useLevels();
  const [yearId, setYearId] = useState('');
  const [periodId, setPeriodId] = useState('');
  const shownYearId = yearId || defaultYear(years.data?.data)?.id || '';
  const periods = usePeriods(shownYearId);
  const period = periods.data?.data.find((p) => p.id === periodId) ?? periods.data?.data[0];
  const [offering, setOffering] = useState(false);

  const offerings = useQuery({
    queryKey: ['course-offerings', period?.id],
    queryFn: () =>
      call(() => api.GET('/api/v1/course-offerings', { params: { query: { academicPeriodId: period?.id } } })),
    enabled: Boolean(period),
  });
  const levelOf = (id: string) => levels.data?.data.find((l) => l.id === id);

  return (
    <>
      <PageHeader
        title="Subjects"
        description="What is taught each term, who teaches it and who takes it. A teacher sees a subject once they are assigned to it."
      />

      <div className="space-y-6">
        <Card
          title="Taught this term"
          actions={
            <Button variant="secondary" disabled={!period} onClick={() => setOffering(true)}>
              Offer a subject
            </Button>
          }
        >
          <div className="mb-4 grid gap-4 sm:grid-cols-2">
            <SelectInput
              label="Year"
              value={shownYearId}
              onChange={(e) => {
                setYearId(e.target.value);
                setPeriodId('');
              }}
            >
              {years.data?.data.map((y) => (
                <option key={y.id} value={y.id}>
                  {y.name}
                  {y.isCurrent ? ' (current)' : ''}
                </option>
              ))}
            </SelectInput>
            <SelectInput label="Term or semester" value={period?.id ?? ''} onChange={(e) => setPeriodId(e.target.value)}>
              {periods.data?.data.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {levelOf(p.levelId)?.name ?? ''}
                </option>
              ))}
            </SelectInput>
          </div>
          <ErrorNotice error={years.error ?? periods.error ?? offerings.error} onRetry={() => offerings.refetch()} />
          {periods.data && periods.data.data.length === 0 && (
            <EmptyState title="This year has no terms yet">
              Add them in{' '}
              <Link to="/academic" className="font-semibold text-brand-700 underline">
                Years and terms
              </Link>
              .
            </EmptyState>
          )}
          {offerings.isPending && period && <Loading />}
          {offerings.data && offerings.data.data.length === 0 && (
            <EmptyState title={`Nothing is taught in ${period?.name ?? 'this term'} yet`}>
              Offer a subject from the catalogue below.
            </EmptyState>
          )}
          {offerings.data && offerings.data.data.length > 0 && (
            <Table
              head={
                <tr>
                  <th className={th}>Subject</th>
                  <th className={th}>Section</th>
                  <th className={th}>Taught by</th>
                  <th className={th}>Pupils</th>
                  <th className={th}>Marking</th>
                </tr>
              }
            >
              {offerings.data.data.map((o) => (
                <tr key={o.id} className="hover:bg-slate-50">
                  <td className={td}>
                    <Link to={`/subjects/${o.id}`} className="font-medium text-brand-700 hover:underline">
                      {o.displayName ?? o.courseName}
                    </Link>
                    <span className="ml-2 font-mono text-xs text-slate-500">{o.courseCode}</span>
                  </td>
                  <td className={td}>{o.sectionCode}</td>
                  <td className={td}>
                    {o.teachers.length > 0 ? teacherNames(o) : <Badge status="SUBMITTED">No teacher yet</Badge>}
                  </td>
                  <td className={td}>{o.enrolled}</td>
                  <td className={td}>
                    {o.assessmentSchemeId ? <Badge status="ACTIVE">Set</Badge> : <Badge status="SUBMITTED">Not set</Badge>}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <CatalogueCard levels={levels.data?.data ?? []} />
      </div>

      {period && (
        <OfferSubjectDialog
          open={offering}
          period={period}
          level={levelOf(period.levelId)}
          onClose={() => setOffering(false)}
        />
      )}
    </>
  );
}

function CatalogueCard({ levels }: { levels: Level[] }) {
  const [levelId, setLevelId] = useState('');
  const level = levels.find((l) => l.id === levelId) ?? levels[0];
  const courses = useCourses(level?.id);
  const [editing, setEditing] = useState<Course | 'new' | null>(null);
  const semesters = level?.periodType === 'SEMESTER';

  return (
    <Card
      title="Subject catalogue"
      actions={
        <Button variant="secondary" disabled={!level} onClick={() => setEditing('new')}>
          Add a subject
        </Button>
      }
    >
      <div className="mb-4 max-w-xs">
        <SelectInput label="Level" value={level?.id ?? ''} onChange={(e) => setLevelId(e.target.value)}>
          {levels.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectInput>
      </div>
      {courses.isPending && level && <Loading />}
      <ErrorNotice error={courses.error} onRetry={() => courses.refetch()} />
      {courses.data && courses.data.data.length === 0 && (
        <EmptyState title="No subjects at this level yet">Add the subjects this level teaches.</EmptyState>
      )}
      {courses.data && courses.data.data.length > 0 && (
        <Table
          head={
            <tr>
              <th className={th}>Code</th>
              <th className={th}>Subject</th>
              <th className={th}>Core</th>
              <th className={th}>Periods a week</th>
              {semesters && <th className={th}>Credit hours</th>}
              <th className={th} />
            </tr>
          }
        >
          {courses.data.data.map((c) => (
            <tr key={c.id}>
              <td className={`${td} font-mono text-xs`}>{c.code}</td>
              <td className={`${td} font-medium`}>{c.name}</td>
              <td className={td}>{c.isCore ? 'Yes' : 'No'}</td>
              <td className={td}>{c.periodsPerWeek}</td>
              {semesters && <td className={td}>{score(c.creditHours)}</td>}
              <td className={`${td} text-right`}>
                <Button variant="ghost" onClick={() => setEditing(c)}>
                  Edit
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {level && (
        <CourseDialog
          open={editing !== null}
          level={level}
          course={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

function CourseDialog({
  open,
  level,
  course,
  onClose,
}: {
  open: boolean;
  level: Level;
  course: Course | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const semesters = level.periodType === 'SEMESTER';
  const [form, setForm] = useState({ code: '', name: '', shortName: '', isCore: false, periodsPerWeek: '', creditHours: '' });
  useEffect(() => {
    if (!open) return;
    setForm({
      code: course?.code ?? '',
      name: course?.name ?? '',
      shortName: course?.shortName ?? '',
      isCore: course?.isCore ?? false,
      periodsPerWeek: course ? String(course.periodsPerWeek) : '',
      creditHours: course?.creditHours != null ? String(course.creditHours) : '',
    });
  }, [open, course]);

  const done = () => {
    void queryClient.invalidateQueries({ queryKey: ['courses'] });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const shared = {
        name: form.name.trim(),
        shortName: form.shortName.trim() || null,
        isCore: form.isCore,
        periodsPerWeek: Number(form.periodsPerWeek),
        creditHours: semesters ? optionalNumber(form.creditHours) : null,
      };
      return course
        ? call(() =>
            api.PATCH('/api/v1/courses/{course_id}', {
              params: { path: { course_id: course.id } },
              // A term level carries no credit hours, and the API refuses one sent.
              body: semesters ? shared : { ...shared, creditHours: undefined },
            }),
          )
        : call(() =>
            api.POST('/api/v1/courses', {
              // One period per lesson; doubles are a timetabling choice, not set up here yet.
              body: { ...shared, levelId: level.id, code: form.code.trim(), sessionLength: 1 },
            }),
          );
    },
    onSuccess: done,
  });
  const retire = useMutation({
    mutationFn: () =>
      call(() =>
        api.PATCH('/api/v1/courses/{course_id}', {
          params: { path: { course_id: course?.id ?? '' } },
          body: { isActive: false },
        }),
      ),
    onSuccess: done,
  });
  const error = save.error instanceof ApiError ? save.error : null;
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [name]: e.target.value }));

  return (
    <Dialog open={open} title={course ? `Edit ${course.name}` : `Add a subject to ${level.name}`} onClose={onClose}>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {!course && (
          <TextInput label="Code" required placeholder="MATH" value={form.code} onChange={set('code')} error={error?.fieldError('code')} hint="Letters, numbers and dashes" />
        )}
        <TextInput label="Name" required placeholder="Mathematics" value={form.name} onChange={set('name')} error={error?.fieldError('name')} />
        <TextInput label="Short name" value={form.shortName} onChange={set('shortName')} error={error?.fieldError('shortName')} hint="For narrow columns, like Maths" />
        <TextInput
          label="Periods a week"
          type="number"
          min={1}
          max={40}
          required
          value={form.periodsPerWeek}
          onChange={set('periodsPerWeek')}
          error={error?.fieldError('periodsPerWeek')}
        />
        {semesters && (
          <TextInput
            label="Credit hours"
            type="number"
            min={0.5}
            max={99}
            step={0.5}
            required
            value={form.creditHours}
            onChange={set('creditHours')}
            error={error?.fieldError('creditHours')}
          />
        )}
        <div className="sm:col-span-2">
          <Checkbox
            label="A core subject"
            hint="Taken by every pupil at the level, rather than chosen"
            checked={form.isCore}
            onChange={(e) => setForm((f) => ({ ...f, isCore: e.target.checked }))}
          />
        </div>
        <div className="sm:col-span-2">
          <ErrorNotice error={save.error ?? retire.error} shownFields={Object.keys(form)} />
        </div>
        <div className="flex flex-wrap justify-between gap-2 sm:col-span-2">
          {course ? (
            <Button variant="dangerGhost" busy={retire.isPending} onClick={() => retire.mutate()}>
              Retire this subject
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" busy={save.isPending}>
              {course ? 'Save' : 'Add subject'}
            </Button>
          </div>
        </div>
        {course && (
          <p className="text-xs text-slate-500 sm:col-span-2">
            A retired subject leaves the catalogue but keeps its history: past terms, marks and report cards still
            show it.
          </p>
        )}
      </form>
    </Dialog>
  );
}

function OfferSubjectDialog({
  open,
  period,
  level,
  onClose,
}: {
  open: boolean;
  period: Period;
  level: Level | undefined;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const courses = useCourses(period.levelId);
  const semesters = period.periodType === 'SEMESTER';
  const [form, setForm] = useState({ courseId: '', sectionCode: 'A', periodsPerWeek: '', creditHours: '', maxEnrollment: '' });
  const course = courses.data?.data.find((c) => c.id === form.courseId) ?? courses.data?.data[0];

  // A fresh form each time, filled from the chosen subject's catalogue entry.
  useEffect(() => {
    if (open) setForm({ courseId: '', sectionCode: 'A', periodsPerWeek: '', creditHours: '', maxEnrollment: '' });
  }, [open]);
  useEffect(() => {
    if (!course) return;
    setForm((f) => ({
      ...f,
      periodsPerWeek: String(course.periodsPerWeek),
      creditHours: course.creditHours != null ? String(course.creditHours) : '',
    }));
  }, [course]);

  const offer = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/course-offerings', {
          body: {
            academicPeriodId: period.id,
            courseId: course?.id ?? '',
            sectionCode: form.sectionCode.trim() || null,
            periodsPerWeek: Number(form.periodsPerWeek),
            creditHours: semesters ? optionalNumber(form.creditHours) : null,
            maxEnrollment: optionalNumber(form.maxEnrollment),
          },
        }),
      ),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['course-offerings'] });
      onClose();
      navigate(`/subjects/${created.id}`);
    },
  });
  const error = offer.error instanceof ApiError ? offer.error : null;
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [name]: e.target.value }));

  return (
    <Dialog open={open} title={`Offer a subject in ${period.name}`} onClose={onClose}>
      {courses.data && courses.data.data.length === 0 ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            {level?.name ?? 'This level'} has no subjects in its catalogue yet. Add one first, then offer it here.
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
            offer.mutate();
          }}
        >
          <div className="sm:col-span-2">
            <SelectInput label="Subject" value={course?.id ?? ''} onChange={set('courseId')} error={error?.fieldError('courseId')}>
              {courses.data?.data.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.code})
                </option>
              ))}
            </SelectInput>
          </div>
          <TextInput label="Section" value={form.sectionCode} onChange={set('sectionCode')} error={error?.fieldError('sectionCode')} hint="A, B… when a subject is taught in several groups" />
          <TextInput label="Periods a week" type="number" min={1} max={40} required value={form.periodsPerWeek} onChange={set('periodsPerWeek')} error={error?.fieldError('periodsPerWeek')} />
          {semesters && (
            <TextInput label="Credit hours" type="number" min={0.5} max={30} step={0.5} required value={form.creditHours} onChange={set('creditHours')} error={error?.fieldError('creditHours')} />
          )}
          <TextInput label="Most pupils" type="number" min={1} max={1000} value={form.maxEnrollment} onChange={set('maxEnrollment')} error={error?.fieldError('maxEnrollment')} hint="Leave empty for no limit" />
          <div className="sm:col-span-2">
            <ErrorNotice error={offer.error} shownFields={['courseId', 'sectionCode', 'periodsPerWeek', 'creditHours', 'maxEnrollment']} />
          </div>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" busy={offer.isPending} disabled={!course}>
              Offer it
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

// ── One subject ─────────────────────────────────────────────────────────────

export function SubjectPage() {
  const { offeringId = '' } = useParams();
  const offering = useQuery({
    queryKey: ['course-offerings', 'one', offeringId],
    queryFn: () =>
      call(() => api.GET('/api/v1/course-offerings/{offering_id}', { params: { path: { offering_id: offeringId } } })),
    retry: false,
  });
  const periods = useAllPeriods();
  const levels = useLevels();
  const can = useCan();
  const [notice, setNotice] = useState<string | null>(null);

  if (offering.error instanceof ApiError && offering.error.status === 404) {
    return (
      <EmptyState title="That subject could not be found">
        <Link to="/subjects" className="font-semibold text-brand-700 underline">
          Back to subjects
        </Link>
      </EmptyState>
    );
  }

  const o = offering.data;
  const period = periods.data?.data.find((p) => p.id === o?.academicPeriodId);
  const level = levels.data?.data.find((l) => l.id === o?.levelId);

  return (
    <>
      <Link to="/subjects" className="mb-4 inline-block text-sm font-semibold text-brand-700">
        ← Subjects
      </Link>
      <PageHeader
        title={o ? (o.displayName ?? o.courseName) : 'Subject'}
        description={
          o && [o.courseCode, `Section ${o.sectionCode}`, period?.name, level?.name].filter(Boolean).join(' · ')
        }
        actions={o && <Badge status={o.status} />}
      />
      {offering.isPending && <Loading />}
      <ErrorNotice error={offering.error} onRetry={() => offering.refetch()} />
      {notice && (
        <div className="mb-4">
          <SuccessNotice>{notice}</SuccessNotice>
        </div>
      )}
      {o && (
        <div className="space-y-6">
          <TeachersCard offering={o} />
          {can('timetable.read') && (
            <TimetablingCard
              offeringId={o.id}
              levelId={o.levelId}
              academicYearId={period?.academicYearId}
              editable={can('offerings.manage')}
            />
          )}
          <MarkingCard offering={o} />
          <PupilsCard offering={o} period={period} onNotice={setNotice} />
        </div>
      )}
    </>
  );
}

function TeachersCard({ offering }: { offering: Offering }) {
  const queryClient = useQueryClient();
  const [assigning, setAssigning] = useState(false);
  const [ending, setEnding] = useState<Offering['teachers'][number] | null>(null);
  const end = useMutation({
    mutationFn: (assignmentId: string) =>
      call(() =>
        api.DELETE('/api/v1/course-offerings/{offering_id}/teachers/{assignment_id}', {
          params: { path: { offering_id: offering.id, assignment_id: assignmentId } },
        }),
      ),
    onSuccess: () => {
      setEnding(null);
      void queryClient.invalidateQueries({ queryKey: ['course-offerings'] });
    },
  });

  return (
    <Card
      title="Taught by"
      actions={
        <Button variant="secondary" onClick={() => setAssigning(true)}>
          Assign a teacher
        </Button>
      }
    >
      {offering.teachers.length === 0 ? (
        <EmptyState title="No teacher yet">
          A teacher sees this subject, its registers and its marks once they are assigned.
        </EmptyState>
      ) : (
        <Table
          head={
            <tr>
              <th className={th}>Teacher</th>
              <th className={th}>Role</th>
              <th className={th}>Since</th>
              <th className={th} />
            </tr>
          }
        >
          {offering.teachers.map((t) => (
            <tr key={t.assignmentId}>
              <td className={`${td} font-medium`}>{fullName(t)}</td>
              <td className={td}>{TEACHER_ROLES[t.role] ?? t.role}</td>
              <td className={td}>{formatDate(t.assignedAt)}</td>
              <td className={`${td} text-right`}>
                <Button variant="dangerGhost" onClick={() => setEnding(t)}>
                  Remove
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      )}

      <AssignTeacherDialog open={assigning} offering={offering} onClose={() => setAssigning(false)} />
      <Dialog open={ending !== null} title={`Remove ${ending ? fullName(ending) : ''}?`} onClose={() => setEnding(null)}>
        <p className="text-sm text-slate-700">
          They stop seeing this subject straight away: no more registers or marks for it. What they recorded stays,
          with their name on it.
        </p>
        <div className="mt-3">
          <ErrorNotice error={end.error} />
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setEnding(null)}>
            Cancel
          </Button>
          <Button variant="danger" busy={end.isPending} onClick={() => ending && end.mutate(ending.assignmentId)}>
            Remove teacher
          </Button>
        </div>
      </Dialog>
    </Card>
  );
}

function AssignTeacherDialog({ open, offering, onClose }: { open: boolean; offering: Offering; onClose: () => void }) {
  const queryClient = useQueryClient();
  const staff = useActiveStaff();
  const assigned = new Set(offering.teachers.map((t) => t.teacherUserId));
  const choices = (staff.data?.data ?? []).filter((s) => s.staffType === 'TEACHING' && !assigned.has(s.userId));
  const [teacherId, setTeacherId] = useState('');
  const [role, setRole] = useState('LEAD');
  const chosen = choices.find((s) => s.userId === teacherId) ?? choices[0];
  useEffect(() => {
    if (open) {
      setTeacherId('');
      setRole(offering.teachers.length === 0 ? 'LEAD' : 'CO_TEACHER');
    }
  }, [open, offering.teachers.length]);

  const assign = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/course-offerings/{offering_id}/teachers', {
          params: { path: { offering_id: offering.id } },
          body: { teacherUserId: chosen?.userId ?? '', role: role as 'LEAD' | 'CO_TEACHER' | 'ASSISTANT' },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['course-offerings'] });
      onClose();
    },
  });

  return (
    <Dialog open={open} title={`Assign a teacher to ${offering.courseName}`} onClose={onClose}>
      {staff.isPending && <Loading />}
      <ErrorNotice error={staff.error} onRetry={() => staff.refetch()} />
      {staff.data && choices.length === 0 ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            {assigned.size > 0
              ? 'Every active teacher is already on this subject.'
              : 'There are no active teaching staff to choose from.'}
          </p>
          <div className="flex justify-end">
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        </div>
      ) : (
        staff.data && (
          <form
            className="space-y-4"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              assign.mutate();
            }}
          >
            <SelectInput label="Teacher" value={chosen?.userId ?? ''} onChange={(e) => setTeacherId(e.target.value)}>
              {choices.map((s) => (
                <option key={s.userId} value={s.userId}>
                  {staffLabel(s)}
                </option>
              ))}
            </SelectInput>
            <SelectInput label="Role" value={role} onChange={(e) => setRole(e.target.value)}>
              {Object.entries(TEACHER_ROLES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </SelectInput>
            <ErrorNotice error={assign.error} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" busy={assign.isPending} disabled={!chosen}>
                Assign
              </Button>
            </div>
          </form>
        )
      )}
    </Dialog>
  );
}

function MarkingCard({ offering }: { offering: Offering }) {
  const [setting, setSetting] = useState(false);
  const schemes = useQuery({
    queryKey: ['assessment-schemes'],
    queryFn: () => call(() => api.GET('/api/v1/assessment-schemes')),
  });
  const scales = useQuery({
    queryKey: ['grading-scales', 'active'],
    queryFn: () => call(() => api.GET('/api/v1/grading-scales/active')),
  });
  const scheme = schemes.data?.data.find((s) => s.id === offering.assessmentSchemeId);
  const scale = scales.data?.data.find((s) => s.id === offering.gradingScaleId);

  return (
    <Card
      title="Marking"
      actions={
        <Button variant="secondary" onClick={() => setSetting(true)}>
          {offering.assessmentSchemeId ? 'Change' : 'Set marking'}
        </Button>
      }
    >
      <ErrorNotice error={schemes.error ?? scales.error} />
      {!offering.assessmentSchemeId ? (
        <EmptyState title="Not set yet">
          Marks cannot be entered until this subject has a marking scheme and a grading scale.
        </EmptyState>
      ) : (
        <div className="space-y-3 text-sm text-slate-700">
          <p>
            Marked on <strong>{scheme?.name ?? 'a marking scheme'}</strong>, graded on{' '}
            <strong>{scale ? `${scale.name} (version ${scale.version})` : 'a scale that has since been replaced'}</strong>.
          </p>
          {scheme && <ComponentsTable scheme={scheme} />}
        </div>
      )}
      <SetMarkingDialog
        open={setting}
        offering={offering}
        schemes={schemes.data?.data ?? []}
        scales={scales.data?.data ?? []}
        onClose={() => setSetting(false)}
      />
    </Card>
  );
}

export function ComponentsTable({ scheme }: { scheme: Schemas['SchemeOut'] }) {
  return (
    <Table
      head={
        <tr>
          <th className={th}>Part</th>
          <th className={th}>Counts for</th>
          <th className={th}>Marked out of</th>
          <th className={th}>Kind</th>
        </tr>
      }
    >
      {scheme.components.map((c) => (
        <tr key={c.id}>
          <td className={td}>
            <span className="font-medium">{c.name}</span>{' '}
            <span className="font-mono text-xs text-slate-500">{c.code}</span>
          </td>
          <td className={td}>{score(c.weightPercent)}%</td>
          <td className={td}>{score(c.maxRawScore)}</td>
          <td className={td}>{c.componentGroup === 'EXAMINATION' ? 'Exam' : 'Class work'}</td>
        </tr>
      ))}
    </Table>
  );
}

function SetMarkingDialog({
  open,
  offering,
  schemes,
  scales,
  onClose,
}: {
  open: boolean;
  offering: Offering;
  schemes: Schemas['SchemeOut'][];
  scales: Schemas['GradingScaleOut'][];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const usableSchemes = useMemo(() => schemesFor(offering, schemes), [offering, schemes]);
  const usableScales = useMemo(() => scalesFor(offering, scales), [offering, scales]);
  const [schemeId, setSchemeId] = useState('');
  const [scaleId, setScaleId] = useState('');
  useEffect(() => {
    if (open) {
      setSchemeId(offering.assessmentSchemeId ?? '');
      setScaleId(offering.gradingScaleId ?? '');
    }
  }, [open, offering.assessmentSchemeId, offering.gradingScaleId]);
  const scheme = usableSchemes.find((s) => s.id === schemeId) ?? usableSchemes[0];
  const scale = usableScales.find((s) => s.id === scaleId) ?? usableScales[0];

  const attach = useMutation({
    mutationFn: () =>
      call(() =>
        api.PUT('/api/v1/course-offerings/{offering_id}/assessment-scheme', {
          params: { path: { offering_id: offering.id } },
          body: { assessmentSchemeId: scheme?.id ?? '', gradingScaleId: scale?.id ?? '' },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['course-offerings'] });
      onClose();
    },
  });

  return (
    <Dialog open={open} title={`How ${offering.courseName} is marked`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          attach.mutate();
        }}
      >
        {usableSchemes.length === 0 ? (
          <p className="text-sm text-slate-700">
            No marking scheme fits this subject yet.{' '}
            <Link to="/marking-schemes" className="font-semibold text-brand-700 underline">
              Create one
            </Link>{' '}
            first.
          </p>
        ) : (
          <>
            <SelectInput label="Marking scheme" value={scheme?.id ?? ''} onChange={(e) => setSchemeId(e.target.value)}>
              {usableSchemes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.isDefault ? ' (default)' : ''}
                </option>
              ))}
            </SelectInput>
            {scheme && <ComponentsTable scheme={scheme} />}
          </>
        )}
        {usableScales.length === 0 ? (
          <p className="text-sm text-slate-700">
            No grading scale is active for this level. A superadmin creates grading scales.
          </p>
        ) : (
          <SelectInput label="Grading scale" value={scale?.id ?? ''} onChange={(e) => setScaleId(e.target.value)}>
            {usableScales.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · version {s.version} · pass mark {score(s.passMark)}
              </option>
            ))}
          </SelectInput>
        )}
        <p className="text-xs text-slate-500">
          This can be changed until the first mark is entered. After that the subject keeps it, so no total is ever
          worked out two different ways.
        </p>
        <ErrorNotice error={attach.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={attach.isPending} disabled={!scheme || !scale}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function PupilsCard({
  offering,
  period,
  onNotice,
}: {
  offering: Offering;
  period: Period | undefined;
  onNotice: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [dropping, setDropping] = useState<Schemas['OfferingPupilOut'] | null>(null);
  const [reason, setReason] = useState('');
  const pupils = useQuery({
    queryKey: ['course-offerings', offering.id, 'pupils'],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/course-offerings/{offering_id}/enrollments', {
          params: { path: { offering_id: offering.id } },
        }),
      ),
  });
  const drop = useMutation({
    mutationFn: () =>
      call(() =>
        api.DELETE('/api/v1/course-offerings/{offering_id}/enrollments/{student_id}', {
          params: { path: { offering_id: offering.id, student_id: dropping?.studentId ?? '' } },
          body: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => {
      onNotice(`${dropping ? fullName(dropping) : 'The pupil'} no longer takes ${offering.courseName}.`);
      setDropping(null);
      void queryClient.invalidateQueries({ queryKey: ['course-offerings'] });
    },
  });
  const list = pupils.data?.data ?? [];

  return (
    <Card
      title={pupils.data ? `Pupils (${list.length})` : 'Pupils'}
      actions={
        <Button variant="secondary" onClick={() => setAdding(true)}>
          Add pupils
        </Button>
      }
    >
      {pupils.isPending && <Loading />}
      <ErrorNotice error={pupils.error} onRetry={() => pupils.refetch()} />
      {pupils.data && list.length === 0 && (
        <EmptyState title="Nobody takes this subject yet">Add a whole class at once, or pupils one by one.</EmptyState>
      )}
      {list.length > 0 && (
        <Table
          head={
            <tr>
              <th className={th}>Admission no.</th>
              <th className={th}>Name</th>
              <th className={th}>Since</th>
              <th className={th} />
            </tr>
          }
        >
          {list.map((p) => (
            <tr key={p.studentId}>
              <td className={`${td} font-mono text-xs`}>{p.admissionNumber}</td>
              <td className={td}>
                <Link to={`/students/${p.studentId}`} className="font-medium text-brand-700 hover:underline">
                  {fullName(p)}
                </Link>
              </td>
              <td className={td}>{formatDate(p.registeredAt)}</td>
              <td className={`${td} text-right`}>
                <Button
                  variant="dangerGhost"
                  onClick={() => {
                    setReason('');
                    drop.reset();
                    setDropping(p);
                  }}
                >
                  Drop
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      )}

      <AddPupilsDialog
        open={adding}
        offering={offering}
        yearId={period?.academicYearId}
        already={new Set(list.map((p) => p.studentId))}
        onClose={() => setAdding(false)}
        onAdded={onNotice}
      />
      <Dialog
        open={dropping !== null}
        title={`Drop ${dropping ? fullName(dropping) : ''} from ${offering.courseName}?`}
        onClose={() => setDropping(null)}
      >
        <form
          className="space-y-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            drop.mutate();
          }}
        >
          <p className="text-sm text-slate-700">
            Their marks and attendance for this subject are kept, but they stop counting towards results and class
            positions.
          </p>
          <TextInput
            label="Why"
            required
            minLength={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            error={drop.error instanceof ApiError ? drop.error.fieldError('reason') : undefined}
            hint="Kept with the record, for whoever asks later"
          />
          <ErrorNotice error={drop.error} shownFields={['reason']} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDropping(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" busy={drop.isPending} disabled={reason.trim().length < 3}>
              Drop pupil
            </Button>
          </div>
        </form>
      </Dialog>
    </Card>
  );
}

interface Candidate {
  studentId: string;
  admissionNumber: string;
  firstName: string;
  lastName: string;
}

/** Pupils from one class, or every pupil at the subject's level. */
function AddPupilsDialog({
  open,
  offering,
  yearId,
  already,
  onClose,
  onAdded,
}: {
  open: boolean;
  offering: Offering;
  yearId: string | undefined;
  already: Set<string>;
  onClose: () => void;
  onAdded: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const classes = useClasses(yearId);
  const atLevel = (classes.data?.data ?? []).filter((c) => c.levelId === offering.levelId);
  const [source, setSource] = useState('');
  const chosenSource = source || atLevel[0]?.id || 'level';

  const candidates = useQuery({
    queryKey: ['pupils-for', chosenSource, offering.levelId],
    enabled: open,
    queryFn: async (): Promise<Candidate[]> => {
      if (chosenSource === 'level') {
        const result = await call(() =>
          api.GET('/api/v1/students', {
            params: { query: { levelId: offering.levelId, status: 'ACTIVE', limit: 100 } },
          }),
        );
        return result.data.map((s) => ({ ...s, studentId: s.id }));
      }
      const result = await call(() =>
        api.GET('/api/v1/class-groups/{class_group_id}/enrollments', {
          params: { path: { class_group_id: chosenSource } },
        }),
      );
      return result.data;
    },
  });
  const fresh = (candidates.data ?? []).filter((c) => !already.has(c.studentId));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Everyone in the chosen source is ticked to start with: a whole class is the usual case.
  const freshKey = fresh.map((c) => c.studentId).join(',');
  useEffect(() => {
    setPicked(new Set(freshKey ? freshKey.split(',') : []));
  }, [freshKey]);
  useEffect(() => {
    if (open) setSource('');
  }, [open]);

  const enrol = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/course-offerings/{offering_id}/enrollments', {
          params: { path: { offering_id: offering.id } },
          body: { studentIds: [...picked] },
        }),
      ),
    onSuccess: (result) => {
      onAdded(`${result.enrolled} ${result.enrolled === 1 ? 'pupil now takes' : 'pupils now take'} ${offering.courseName}.`);
      void queryClient.invalidateQueries({ queryKey: ['course-offerings'] });
      onClose();
    },
  });

  return (
    <Dialog open={open} title={`Add pupils to ${offering.courseName}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          enrol.mutate();
        }}
      >
        <SelectInput label="From" value={chosenSource} onChange={(e) => setSource(e.target.value)}>
          {atLevel.map((c) => (
            <option key={c.id} value={c.id}>
              Class {c.name}
            </option>
          ))}
          <option value="level">Every pupil at this level</option>
        </SelectInput>
        {candidates.isPending && <Loading />}
        <ErrorNotice error={classes.error ?? candidates.error} />
        {candidates.data && fresh.length === 0 && (
          <p className="text-sm text-slate-600">
            {candidates.data.length === 0 ? 'Nobody to add from here.' : 'Everyone here already takes this subject.'}
          </p>
        )}
        {fresh.length > 0 && (
          <fieldset className="max-h-72 space-y-2 overflow-y-auto rounded-md p-3 ring-1 ring-inset ring-slate-200">
            <legend className="sr-only">Pupils</legend>
            <Checkbox
              label={<span className="font-semibold">Everyone ({fresh.length})</span>}
              checked={picked.size === fresh.length}
              onChange={(e) => setPicked(new Set(e.target.checked ? fresh.map((c) => c.studentId) : []))}
            />
            {fresh.map((c) => (
              <Checkbox
                key={c.studentId}
                label={`${fullName(c)} · ${c.admissionNumber}`}
                checked={picked.has(c.studentId)}
                onChange={(e) =>
                  setPicked((current) => {
                    const next = new Set(current);
                    if (e.target.checked) next.add(c.studentId);
                    else next.delete(c.studentId);
                    return next;
                  })
                }
              />
            ))}
          </fieldset>
        )}
        <ErrorNotice error={enrol.error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" busy={enrol.isPending} disabled={picked.size === 0}>
            Add {picked.size} {picked.size === 1 ? 'pupil' : 'pupils'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
