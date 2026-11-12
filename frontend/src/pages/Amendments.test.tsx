/**
 * Changing a published mark: a teacher asks from the locked marks grid, and
 * an administrator approves with a fresh confirmation.
 */

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { empty, me, renderAdmin, renderApp, tokens } from '../test/app';
import { fakeApi, json, problem } from '../test/fakeApi';

const grid = {
  courseOfferingId: 'o1',
  schemeName: '30/70',
  gradingScaleName: 'WASSCE',
  components: [
    { id: 'ca', code: 'CA', name: 'Class score', componentGroup: 'CONTINUOUS_ASSESSMENT', weightPercent: 30, maxRawScore: 30, isRequired: true },
    { id: 'exam', code: 'EXAM', name: 'Exam', componentGroup: 'EXAMINATION', weightPercent: 70, maxRawScore: 100, isRequired: true },
  ],
  rows: [
    {
      studentId: 's1',
      courseEnrollmentId: 'e1',
      firstName: 'Ama',
      lastName: 'Mensah',
      admissionNumber: 'DEMO-001',
      marks: { ca: { rawScore: 24, specialCode: null, version: 1 }, exam: { rawScore: 65, specialCode: null, version: 1 } },
      total: 70,
      gradeLabel: 'B2',
      position: 2,
      positionTied: false,
      status: 'LOCKED',
    },
  ],
  submitted: true,
};

function amendment(over: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    status: 'REQUESTED',
    courseOfferingId: 'o1',
    courseCode: 'MATH',
    courseName: 'Mathematics',
    studentId: 's1',
    studentName: 'Ama Mensah',
    admissionNumber: 'DEMO-001',
    componentCode: 'EXAM',
    componentName: 'Exam',
    maxRawScore: 100,
    oldRawScore: 65,
    newRawScore: 95,
    oldSpecialCode: null,
    newSpecialCode: null,
    oldTotal: 70,
    newTotal: 91,
    oldGradeLabel: 'B2',
    newGradeLabel: 'A1',
    reason: 'Page 4 was missed',
    requestedByName: 'Kojo Asante',
    requestedAt: '2026-10-25T09:00:00Z',
    decidedByName: null,
    decidedAt: null,
    rejectionReason: null,
    reportCardVersion: null,
    ...over,
  };
}

describe('a teacher', () => {
  it('asks for a published mark to change, with a reason', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('TEACHER')),
      'GET /api/v1/me/teaching': empty,
      'GET /api/v1/course-offerings/o1/marks': () => json(200, grid),
      'GET /api/v1/course-offerings/o1/grade-amendments': [empty, () => json(200, { data: [amendment()] })],
      'POST /api/v1/grade-amendments': () => json(201, amendment()),
    });
    renderApp('/marks/o1');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Request a change' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Part'), 'exam');
    expect(within(dialog).getByText('65')).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('Correct mark'), '101');
    expect(within(dialog).getByText('At most 100')).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText('Correct mark'));
    await user.type(within(dialog).getByLabelText('Correct mark'), '95');
    await user.type(within(dialog).getByLabelText('Why it needs to change'), 'Page 4 was missed');
    await user.click(within(dialog).getByRole('button', { name: 'Send request' }));

    expect(await screen.findByText('Waiting')).toBeInTheDocument();
    expect(screen.getByText(/Total 70 \(B2\) → 91 \(A1\)/)).toBeInTheDocument();
    expect(sent.find((s) => s.method === 'POST' && s.path === '/api/v1/grade-amendments')?.body).toEqual({
      courseOfferingId: 'o1',
      studentId: 's1',
      assessmentComponentId: 'exam',
      newRawScore: 95,
      newSpecialCode: null,
      reason: 'Page 4 was missed',
    });
  });
});

describe('an administrator', () => {
  it('approves after confirming it is them, and is told the card was reissued', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena')),
      'GET /api/v1/grade-amendments': [() => json(200, { data: [amendment()] }), empty],
      'POST /api/v1/grade-amendments/a1/approve': [
        () => problem(403, 'STEP_UP_REQUIRED', 'Please confirm it is you to continue with this action.'),
        () => json(200, amendment({ status: 'APPLIED', reportCardVersion: 2, decidedByName: 'Abena Asante' })),
      ],
      'POST /api/v1/auth/step-up': () => json(200, { verifiedAt: '2026-10-25T09:00:00Z', expiresInSeconds: 600 }),
    });
    renderAdmin('/grade-changes');
    const user = userEvent.setup();

    expect(await screen.findByText('65 → 95')).toBeInTheDocument();
    expect(screen.getByText('70 (B2) → 91 (A1)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Approve and reissue' }));

    await user.type(await within(dialog).findByLabelText('Password'), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText(/reissued as version 2/)).toBeInTheDocument();
    await waitFor(() =>
      expect(sent.filter((s) => s.path === '/api/v1/grade-amendments/a1/approve')).toHaveLength(2),
    );
  });

  it('turns a request down with a reason the teacher will see', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena')),
      'GET /api/v1/grade-amendments': [() => json(200, { data: [amendment()] }), empty],
      'POST /api/v1/grade-amendments/a1/reject': () =>
        json(200, amendment({ status: 'REJECTED', rejectionReason: 'Marked correctly' })),
    });
    renderAdmin('/grade-changes');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Turn down' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why'), 'Marked correctly');
    await user.click(within(dialog).getByRole('button', { name: 'Turn it down' }));

    expect(await screen.findByText(/was turned down/)).toBeInTheDocument();
    expect(sent.find((s) => s.path === '/api/v1/grade-amendments/a1/reject')?.body).toEqual({ reason: 'Marked correctly' });
  });
});
