/**
 * The timetable screens over the fake network: a lesson placed only once the
 * server says it fits, a move checked without clashing with itself, a term
 * started, a school day built, and teachers' and pupils' own weeks.
 */

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { me, renderApp, tokens } from '../../test/app';
import { fakeApi, json, problem } from '../../test/fakeApi';

const ADMIN = ['timetable.read', 'timetable.edit', 'timetable.publish', 'rooms.manage', 'offerings.manage'];
const admin = () => json(200, me('ADMIN', 'Abena', { permissions: ADMIN }));

const year = { id: 'y1', name: '2026/2027', isCurrent: true, startDate: '2026-09-07', endDate: '2027-07-23', status: 'OPEN' };
const period = {
  id: 'p1', academicYearId: 'y1', levelId: 'l1', periodType: 'TERM', sequence: 1, name: 'Term 1',
  startDate: '2026-09-07', endDate: '2026-12-18', status: 'OPEN',
};
const lookups = {
  'GET /api/v1/academic-years': () => json(200, { data: [year] }),
  'GET /api/v1/academic-periods': () => json(200, { data: [period] }),
  'GET /api/v1/levels': () => json(200, { data: [{ id: 'l1', code: 'JHS', name: 'Junior High', periodType: 'TERM', periodsPerYear: 3, sortOrder: 1, isActive: true }] }),
  'GET /api/v1/rooms': () => json(200, { data: [] }),
};

const slot = (id: string, day: number, start: string, end: string, label: string, type = 'TEACHING', index = 0) => ({
  id, dayOfWeek: day, slotIndex: index, startTime: `${start}:00`, endTime: `${end}:00`, slotType: type, label,
});
const slots = [
  slot('s1', 1, '08:00', '08:40', 'P1'),
  slot('s2', 1, '08:40', '09:20', 'P2', 'TEACHING', 1),
  slot('s3', 1, '09:20', '09:40', 'Break', 'BREAK', 2),
  slot('s4', 2, '08:00', '08:40', 'P1'),
  slot('s5', 2, '08:40', '09:20', 'P2', 'TEACHING', 1),
  slot('s6', 2, '09:20', '09:40', 'Break', 'BREAK', 2),
];
const named = (id: string, name: string) => ({ id, name });
const maths = {
  offeringId: 'o1', courseName: 'Mathematics', courseCode: 'MATH', sectionCode: 'A', classGroups: [named('c1', '1A')],
  teachers: [named('t1', 'Kwame Mensah')], periodsPerWeek: 5, sessionLength: 1, placed: 1, requiredRoomType: null,
  preferredRoomId: null, optionBlockCode: null,
};
const english = { ...maths, offeringId: 'o2', courseName: 'English', courseCode: 'ENG', teachers: [named('t2', 'Ama Owusu')], placed: 0 };
const entry = {
  id: 'e1', offeringId: 'o1', courseName: 'Mathematics', courseCode: 'MATH', classGroups: [named('c1', '1A')],
  teachers: [named('t1', 'Kwame Mensah')], dayOfWeek: 1, startTime: '08:00:00', endTime: '08:40:00', bellSlotId: 's1',
  room: null, isLocked: false, source: 'MANUAL', notes: null, version: 3,
};
const timetable = (extra: Record<string, unknown> = {}) => ({
  id: 'tt1', academicPeriodId: 'p1', periodName: 'Term 1', levelId: 'l1', status: 'DRAFT', currentVersion: 0,
  hasUnpublishedChanges: true, publishedAt: null,
  bellSchedule: { id: 'b1', levelId: 'l1', name: 'School day', isDefault: true, inUse: true, slots },
  entries: [entry], offerings: [maths, english], ...extra,
});
const fits = (ok: boolean, message = '') =>
  json(200, {
    ok,
    conflicts: ok ? [] : [{ type: 'CLASS_DOUBLE_BOOKED', resource: { kind: 'CLASS_GROUP', id: 'c1', name: '1A' }, message }],
    warnings: [],
  });

describe('building the timetable', () => {
  it('places a lesson only once the server says it fits', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': admin,
      ...lookups,
      'GET /api/v1/timetables/p1': () => json(200, timetable()),
      'POST /api/v1/timetables/tt1/entries/validate': async (request) => {
        const body = (await request.json()) as { courseOfferingId: string };
        return body.courseOfferingId === 'o1' ? fits(false, '1A already has Mathematics at Monday 08:00.') : fits(true);
      },
      'POST /api/v1/timetables/tt1/entries': () =>
        json(201, { entry: { ...entry, id: 'e2', offeringId: 'o2', courseName: 'English', startTime: '08:40:00', endTime: '09:20:00', bellSlotId: 's2' }, warnings: [] }),
    });
    renderApp('/timetable');
    const user = userEvent.setup();

    const week = await screen.findByRole('table', { name: 'Week' });
    expect(within(week).getByRole('button', { name: /Mathematics/ })).toBeInTheDocument();
    expect(within(week).getAllByText('Break')).toHaveLength(2);
    expect(screen.getByText(/English/, { selector: 'p' })).toBeInTheDocument(); // still to place

    await user.click(screen.getByRole('button', { name: 'Place a lesson on Monday at 08:40' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Subject'), 'o1');
    expect(await within(dialog).findByText('1A already has Mathematics at Monday 08:00.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Place it' })).toBeDisabled();

    await user.selectOptions(within(dialog).getByLabelText('Subject'), 'o2');
    expect(await within(dialog).findByText('It fits.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Place it' }));
    expect(await screen.findByText(/English placed on Monday at 08:40/)).toBeInTheDocument();
    expect(sent.find((s) => s.method === 'POST' && s.path === '/api/v1/timetables/tt1/entries')?.body).toEqual({
      courseOfferingId: 'o2',
      startSlotId: 's2',
      roomId: null,
    });
  });

  it('checks a move without the lesson clashing with itself, and sends the version it read', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': admin,
      ...lookups,
      'GET /api/v1/timetables/p1': () => json(200, timetable()),
      'POST /api/v1/timetables/tt1/entries/validate': () => fits(true),
      'PATCH /api/v1/timetables/tt1/entries/e1': () => json(200, { entry: { ...entry, dayOfWeek: 2, bellSlotId: 's4', version: 4 }, warnings: [] }),
    });
    renderApp('/timetable');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: /Mathematics/ }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Day'), '2');
    expect(await within(dialog).findByText('It fits.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Move it' }));
    expect(await screen.findByText(/Mathematics moved to Tuesday at 08:00/)).toBeInTheDocument();

    expect(sent.find((s) => s.path.endsWith('/validate'))?.body).toEqual({
      courseOfferingId: 'o1', startSlotId: 's4', roomId: null, exceptEntryId: 'e1',
    });
    expect(sent.find((s) => s.method === 'PATCH')?.body).toEqual({ startSlotId: 's4', roomId: null, clearRoom: true, version: 3 });
  });

  it('starts a term’s timetable on the level’s default day', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': admin,
      ...lookups,
      'GET /api/v1/timetables/p1': [() => problem(404, 'NOT_FOUND', 'The timetable for that term could not be found.'), () => json(200, timetable({ entries: [] }))],
      'GET /api/v1/bell-schedules': () => json(200, { data: [{ id: 'b1', levelId: 'l1', name: 'School day', isDefault: true, inUse: false, slots }] }),
      'POST /api/v1/timetables': () => json(201, timetable({ entries: [] })),
    });
    renderApp('/timetable');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Start the timetable' }));
    await waitFor(() => expect(sent.find((s) => s.path === '/api/v1/timetables')?.body).toEqual({ academicPeriodId: 'p1', bellScheduleId: 'b1' }));
    expect(await screen.findByRole('table', { name: 'Week' })).toBeInTheDocument();
  });

  it('builds a school day once and copies it to the days chosen', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': admin,
      ...lookups,
      'GET /api/v1/bell-schedules': () => json(200, { data: [] }),
      'POST /api/v1/bell-schedules': () => json(201, {}),
    });
    renderApp('/bell-schedules');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'New schedule' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByLabelText('Friday')); // Monday to Thursday only
    await user.click(within(dialog).getByRole('button', { name: 'Make the schedule' }));
    await waitFor(() => expect(sent.find((s) => s.method === 'POST' && s.path === '/api/v1/bell-schedules')).toBeDefined());
    const body = sent.find((s) => s.method === 'POST' && s.path === '/api/v1/bell-schedules')!.body as {
      slots: { dayOfWeek: number; slotType: string }[];
    };
    expect(new Set(body.slots.map((s) => s.dayOfWeek))).toEqual(new Set([1, 2, 3, 4]));
    expect(body.slots.filter((s) => s.dayOfWeek === 1)).toHaveLength(11);
  });
});

describe('own timetables', () => {
  const lesson = (day: number, start: string, course: string, classes: string[]) => ({
    dayOfWeek: day, startTime: `${start}:00`, endTime: `${start.slice(0, 2)}:40:00`, courseName: course, courseCode: course.slice(0, 4).toUpperCase(),
    classGroups: classes, teachers: ['Kwame Mensah'], room: 'B12 Science lab',
  });

  it('shows a teacher their week, with the class for each lesson', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('TEACHER', 'Kwame', { permissions: ['timetable.read', 'teacher_availability.manage'] })),
      'GET /api/v1/timetables/me': () =>
        json(200, { periodName: 'Term 1', version: 2, publishedAt: '2026-10-20T09:00:00Z', lessons: [lesson(1, '08:00', 'Mathematics', ['1A']), lesson(2, '08:00', 'Science', ['1B'])] }),
    });
    renderApp('/my-timetable');
    const week = await screen.findByRole('table', { name: 'Week' });
    expect(within(week).getByText('1A · B12 Science lab')).toBeInTheDocument();
    expect(within(week).getByText('1B · B12 Science lab')).toBeInTheDocument();
    expect(screen.getByText(/Term 1 · version 2/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Times I cannot teach' })).toBeInTheDocument();
  });

  it('says so when nothing is published yet', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('STUDENT', 'Ama', { permissions: ['timetable.read'] })),
      'GET /api/v1/timetables/me': () => json(200, { periodName: null, version: null, publishedAt: null, lessons: [] }),
    });
    renderApp('/my-timetable');
    expect(await screen.findByText('No timetable yet')).toBeInTheDocument();
  });

  it('lets a teacher say when they cannot teach', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('TEACHER', 'Kwame', { permissions: ['timetable.read', 'teacher_availability.manage'] })),
      'GET /api/v1/me/unavailability': () => json(200, { data: [] }),
      'PUT /api/v1/me/unavailability': () => json(200, { data: [] }),
    });
    renderApp('/my-availability');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add a time' }));
    await user.type(screen.getByLabelText('Why (optional)'), 'Staff meeting');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(sent.find((s) => s.method === 'PUT')?.body).toEqual({
        items: [{ dayOfWeek: 1, startTime: '08:00', endTime: '09:00', kind: 'UNAVAILABLE', reason: 'Staff meeting' }],
      }),
    );
  });
});
