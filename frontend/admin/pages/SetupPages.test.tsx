/**
 * The setup screens, driven as an administrator would, over the fake network:
 * what each sends, and what it says before and after.
 */

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { empty, me, renderAdmin, tokens } from '../../src/test/app';
import { fakeApi, json, problem } from '../../src/test/fakeApi';

const period = {
  id: 'p1',
  academicYearId: 'y1',
  levelId: 'jhs',
  periodType: 'TERM',
  sequence: 1,
  name: 'Term 1',
  startDate: '2026-09-01',
  endDate: '2026-12-18',
  status: 'OPEN',
};
const level = { id: 'jhs', code: 'JHS', name: 'Junior High', periodType: 'TERM', periodsPerYear: 3, sortOrder: 0, isActive: true };

function subject(over: Record<string, unknown> = {}) {
  return {
    id: 'o1',
    academicPeriodId: 'p1',
    levelId: 'jhs',
    periodType: 'TERM',
    courseId: 'c1',
    courseCode: 'SCI',
    courseName: 'Integrated Science',
    sectionCode: 'A',
    displayName: null,
    periodsPerWeek: 4,
    sessionLength: 1,
    creditHours: null,
    maxEnrollment: null,
    status: 'ACTIVE',
    assessmentSchemeId: null,
    gradingScaleId: null,
    enrolled: 1,
    teachers: [],
    ...over,
  };
}

const teacher = {
  userId: 't1',
  firstName: 'Kwame',
  lastName: 'Boateng',
  staffNumber: 'ST-1',
  staffType: 'TEACHING',
  jobTitle: 'Science Teacher',
  employmentStatus: 'ACTIVE',
  primaryLevelId: null,
};
const pupil = {
  studentId: 's1',
  admissionNumber: 'JHS-001',
  firstName: 'Ama',
  lastName: 'Mensah',
  status: 'REGISTERED',
  registeredAt: '2026-09-02T08:00:00Z',
};

function subjectRoutes(extra: Record<string, Parameters<typeof fakeApi>[0][string]> = {}) {
  return {
    'POST /api/v1/auth/refresh': tokens,
    'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena')),
    'GET /api/v1/academic-periods': () => json(200, { data: [period] }),
    'GET /api/v1/levels': () => json(200, { data: [level] }),
    'GET /api/v1/assessment-schemes': empty,
    'GET /api/v1/grading-scales/active': empty,
    'GET /api/v1/course-offerings/o1/enrollments': () => json(200, { data: [pupil] }),
    'GET /api/v1/staff': () => json(200, { data: [teacher] }),
    ...extra,
  };
}

describe('one subject', () => {
  it('says marks wait for marking to be set, and assigns a teacher', async () => {
    const sent = fakeApi(
      subjectRoutes({
        'GET /api/v1/course-offerings/o1': [
          () => json(200, subject()),
          () =>
            json(
              200,
              subject({
                teachers: [
                  { assignmentId: 'a1', teacherUserId: 't1', firstName: 'Kwame', lastName: 'Boateng', role: 'LEAD', assignedAt: '2026-09-03T09:00:00Z' },
                ],
              }),
            ),
        ],
        'POST /api/v1/course-offerings/o1/teachers': () => json(201, { assignmentId: 'a1' }),
      }),
    );
    renderAdmin('/subjects/o1');
    const user = userEvent.setup();

    expect(await screen.findByRole('heading', { name: 'Integrated Science' })).toBeInTheDocument();
    expect(screen.getByText('SCI · Section A · Term 1 · Junior High')).toBeInTheDocument();
    expect(screen.getByText(/Marks cannot be entered until/)).toBeInTheDocument();
    expect(screen.getByText('No teacher yet')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Assign a teacher' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Teacher')).toHaveDisplayValue('Kwame Boateng · Science Teacher');
    // The first teacher on a subject leads it.
    expect(within(dialog).getByLabelText('Role')).toHaveDisplayValue('Lead teacher');
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));

    expect(await screen.findByRole('cell', { name: 'Kwame Boateng' })).toBeInTheDocument();
    expect(sent.find((s) => s.method === 'POST' && s.path.endsWith('/teachers'))?.body).toEqual({
      teacherUserId: 't1',
      role: 'LEAD',
    });
  });

  it('asks why before dropping a pupil, and sends the reason', async () => {
    const sent = fakeApi(
      subjectRoutes({
        'GET /api/v1/course-offerings/o1': () => json(200, subject()),
        'DELETE /api/v1/course-offerings/o1/enrollments/s1': () => json(200, { dropped: true }),
      }),
    );
    renderAdmin('/subjects/o1');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Drop' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Drop pupil' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Why'), 'Moved to the science stream');
    await user.click(confirm);

    expect(await screen.findByText('Ama Mensah no longer takes Integrated Science.')).toBeInTheDocument();
    expect(sent.find((s) => s.method === 'DELETE')?.body).toEqual({ reason: 'Moved to the science stream' });
  });

  it('says plainly when the subject does not exist', async () => {
    fakeApi(
      subjectRoutes({
        'GET /api/v1/course-offerings/o1': () => problem(404, 'NOT_FOUND', 'That subject was not found.'),
      }),
    );
    renderAdmin('/subjects/o1');
    expect(await screen.findByText('That subject could not be found')).toBeInTheDocument();
  });
});

describe('a marking scheme', () => {
  it('cannot be created until its parts are worth 100% in all', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena')),
      'GET /api/v1/assessment-schemes': empty,
      'GET /api/v1/levels': () => json(200, { data: [level] }),
      'GET /api/v1/courses': empty,
      'POST /api/v1/assessment-schemes': () => json(201, { id: 'new' }),
    });
    renderAdmin('/marking-schemes');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'New marking scheme' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Scheme name'), 'JHS 40/60');
    const [classWork, exam] = within(dialog).getAllByLabelText('Worth (%)');
    await user.clear(classWork!);
    await user.type(classWork!, '40');

    expect(within(dialog).getByText('Worth 110% in all — must be 100%')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Create scheme' })).toBeDisabled();

    await user.clear(exam!);
    await user.type(exam!, '60');
    expect(within(dialog).getByText('Worth 100% in all')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Create scheme' }));

    await waitFor(() => expect(sent.some((s) => s.method === 'POST' && s.path === '/api/v1/assessment-schemes')).toBe(true));
    const body = sent.find((s) => s.method === 'POST' && s.path === '/api/v1/assessment-schemes')?.body as {
      components: Array<{ code: string; weightPercent: number }>;
    };
    expect(body.components.map((c) => [c.code, c.weightPercent])).toEqual([
      ['CA', 40],
      ['EXAM', 60],
    ]);
  });
});

describe('a grading scale', () => {
  it('asks for the password again when the ten minutes are up, then saves', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('SUPERADMIN', 'Esi')),
      'GET /api/v1/grading-scales': empty,
      'GET /api/v1/levels': () => json(200, { data: [level] }),
      'POST /api/v1/grading-scales': [
        () => problem(403, 'STEP_UP_REQUIRED', 'Confirm your password to continue.'),
        () => json(201, { id: 'scale-1' }),
      ],
      'POST /api/v1/auth/step-up': () => json(200, { verifiedUntil: '2026-10-24T10:10:00Z' }),
    });
    renderAdmin('/grading-scales');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'New grading scale' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Scale name'), 'JHS scale');
    await user.click(within(dialog).getByRole('button', { name: 'Create scale' }));

    expect(await within(dialog).findByRole('heading', { name: 'Confirm it is you' })).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Password'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    // Sent again by itself once confirmed, with the bands as filled in.
    await waitFor(() => expect(sent.filter((s) => s.path === '/api/v1/grading-scales' && s.method === 'POST')).toHaveLength(2));
    const body = sent.filter((s) => s.path === '/api/v1/grading-scales' && s.method === 'POST')[1]?.body as {
      name: string;
      bands: Array<{ gradeLabel: string; minScore: number }>;
    };
    expect(body.name).toBe('JHS scale');
    expect(body.bands.at(-1)).toMatchObject({ gradeLabel: 'F9', minScore: 0 });
  });
});
