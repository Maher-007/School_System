/**
 * A parent's journey is built from references, never internal ids
 * (decision E1): in the links, in the addresses, and in what is asked of the API.
 */

import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { me, renderApp, tokens } from '../test/app';
import { fakeApi, json } from '../test/fakeApi';

const child = {
  ref: 'stu_AbC123',
  firstName: 'Ama',
  lastName: 'Mensah',
  displayName: 'Ama',
  admissionNumber: 'DEMO-001',
  status: 'ACTIVE',
  boardingStatus: 'DAY',
  level: { code: 'JHS', name: 'Junior High' },
};

const summary = {
  ref: 'rpc_XyZ789',
  studentRef: 'stu_AbC123',
  periodType: 'TERM',
  status: 'PUBLISHED',
  version: 2,
  periodName: 'Term 1',
  academicYearName: '2025/2026',
  levelName: 'Junior High',
  className: 'JHS 2B',
  subjectsCount: 1,
  totalScoreSum: 91,
  overallAverage: 91,
  overallPosition: 1,
  positionTied: false,
  classSize: 4,
  semesterCreditsAttempted: null,
  semesterCreditsEarned: null,
  semesterQualityPoints: null,
  semesterGpa: null,
  cumulativeCredits: null,
  cumulativeQualityPoints: null,
  cgpa: null,
  attendanceRate: null,
  conduct: null,
  attitude: null,
  interest: null,
  classTeacherRemark: null,
  headRemark: null,
  promotionDecision: null,
  nextPeriodBeginsOn: null,
  publishedAt: '2026-10-25T10:00:00Z',
};

const card = {
  ...summary,
  student: { admissionNumber: 'DEMO-001', firstName: 'Ama', lastName: 'Mensah' },
  lines: [
    {
      courseCode: 'MATH',
      courseName: 'Mathematics',
      teacherName: 'Dev Teacher',
      creditHours: null,
      totalScore: 91,
      gradeLabel: 'A1',
      gradePoint: null,
      qualityPoints: null,
      isPass: true,
      position: 1,
      positionTied: false,
      classSize: 4,
      classAverage: 70,
      classHighest: 91,
      teacherRemark: null,
      sortOrder: 0,
      components: [],
    },
  ],
};

describe('a parent', () => {
  it('goes from child to card by reference, and sees a reissued card says so', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('PARENT', 'Efua')),
      'GET /api/v1/me/children': () => json(200, { data: [child] }),
      'GET /api/v1/me/children/stu_AbC123/report-cards': () => json(200, { data: [summary] }),
      'GET /api/v1/me/children/report-cards/rpc_XyZ789': () => json(200, card),
    });
    const router = renderApp('/');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('link', { name: 'Report cards →' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/children/stu_AbC123'));
    await user.click(await screen.findByRole('link', { name: 'Open report card' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/children/report-cards/rpc_XyZ789'));

    expect(await screen.findByText(/Version 2: reissued/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← Back' })).toHaveAttribute('href', '/children/stu_AbC123');
    // Nothing asked of the API named anything but a reference.
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
    expect(sent.filter((s) => uuid.test(s.path))).toEqual([]);
  });
});
