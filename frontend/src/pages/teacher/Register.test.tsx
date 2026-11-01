/**
 * A register over the fake network: a lesson from the timetable that did not
 * happen is cancelled with the reason, and put back when it was a mistake.
 */

import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { me, renderApp, tokens } from '../../test/app';
import { fakeApi, json } from '../../test/fakeApi';

const lesson = (extra: Record<string, unknown> = {}) => ({
  id: 'cs1', courseOfferingId: 'o1', academicPeriodId: 'p1', sessionDate: '2026-11-02', startTime: '08:00:00',
  endTime: '08:40:00', status: 'SCHEDULED', cancellationReason: null, attendanceSubmittedAt: null, timetableId: 'tt1',
  roomId: null, ...extra,
});
const pupil = {
  studentId: 's1', firstName: 'Ama', lastName: 'Mensah', admissionNumber: 'JHS-001', courseEnrollmentId: 'ce1',
  status: null, minutesLate: null, excuseNote: null, version: null,
};

describe('a register', () => {
  it('cancels a lesson that did not happen, with the reason, and puts it back', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('TEACHER', 'Kwame', { permissions: ['student_attendance.record'] })),
      'GET /api/v1/class-sessions/cs1/register': [
        () => json(200, { session: lesson(), entries: [pupil] }),
        () => json(200, { session: lesson({ status: 'CANCELLED', cancellationReason: 'Sports trip' }), entries: [pupil] }),
        () => json(200, { session: lesson(), entries: [pupil] }),
      ],
      'PATCH /api/v1/class-sessions/cs1': [
        () => json(200, lesson({ status: 'CANCELLED', cancellationReason: 'Sports trip' })),
        () => json(200, lesson()),
      ],
    });
    renderApp('/lessons/cs1');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'This lesson did not happen' }));
    await user.type(screen.getByLabelText('Why did it not happen?'), 'Sports trip');
    await user.click(screen.getByRole('button', { name: 'Cancel the lesson' }));

    expect(await screen.findByText(/This lesson was cancelled/)).toBeInTheDocument();
    expect(screen.getByText(/: Sports trip/)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Attendance for Ama Mensah' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'It did happen' }));

    expect(await screen.findByRole('button', { name: 'This lesson did not happen' })).toBeInTheDocument();
    await waitFor(() =>
      expect(sent.filter((s) => s.method === 'PATCH').map((s) => s.body)).toEqual([
        { status: 'CANCELLED', cancellationReason: 'Sports trip' },
        { status: 'SCHEDULED' },
      ]),
    );
  });

  it('offers no cancelling once the register is taken', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('TEACHER', 'Kwame', { permissions: ['student_attendance.record'] })),
      'GET /api/v1/class-sessions/cs1/register': () =>
        json(200, { session: lesson({ status: 'HELD', attendanceSubmittedAt: '2026-11-02T08:10:00Z' }), entries: [{ ...pupil, status: 'PRESENT', version: 1 }] }),
    });
    renderApp('/lessons/cs1');

    expect(await screen.findByText(/· taken/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'This lesson did not happen' })).not.toBeInTheDocument();
  });
});
