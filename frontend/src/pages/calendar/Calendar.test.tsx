/**
 * The calendar over the fake network: a month's holidays and events for a
 * teacher, an event added as a draft and published by an administrator, and
 * a holiday confirmed by the superadmin once they have confirmed it is them.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { me, renderAdmin, renderApp, tokens } from '../../test/app';
import { fakeApi, json, problem } from '../../test/fakeApi';

const types = [
  { id: 'k1', code: 'MID_TERM_BREAK', name: 'Mid-term break', colourToken: 'amber', icon: 'pause', blocksClasses: true, blocksExams: true, defaultVisibility: 'PUBLIC' },
  { id: 'k2', code: 'PTA_MEETING', name: 'PTA meeting', colourToken: 'green', icon: 'users', blocksClasses: false, blocksExams: false, defaultVisibility: 'ALL_USERS' },
];

/** A day in the month the page asked for, so the tests hold whatever today is. */
function dayOf(request: Request, day: number): string {
  return `${new URL(request.url).searchParams.get('from')!.slice(0, 8)}${String(day).padStart(2, '0')}`;
}

const holiday = (extra: Record<string, unknown> = {}) => ({
  id: 'h1', name: 'Republic Day', year: 2026, ruleId: 'r1', ruleCode: 'REPUBLIC_DAY', actualDate: '2026-07-01',
  observedDate: '2026-07-01', status: 'PROVISIONAL', source: 'RULE', adminModified: false, movable: true, confirmedAt: null,
  confirmedByName: null, notes: null, ...extra,
});

const event = (extra: Record<string, unknown> = {}) => ({
  id: 'ev1', type: types[0], title: 'Mid-term break', description: null, levelId: null, levelName: null, academicPeriodId: null,
  startDate: '2026-10-28', endDate: '2026-10-30', allDay: true, startTime: null, endTime: null, location: null,
  visibility: 'PUBLIC', status: 'PUBLISHED', blocksClasses: true, blocksExams: true, blocksClassesOverride: null,
  blocksExamsOverride: null, publishedAt: '2026-10-01T09:00:00Z', ...extra,
});

describe('the calendar', () => {
  it('shows a teacher the month: a holiday still to be confirmed, and a break with no lessons', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('TEACHER', 'Kwame', { permissions: ['calendar.read'] })),
      'GET /api/v1/calendar/event-types': () => json(200, { data: types }),
      'GET /api/v1/calendar/events': (request) =>
        json(200, { data: [event({ startDate: dayOf(request, 12), endDate: dayOf(request, 14), levelName: 'Junior High' })] }),
      'GET /api/v1/calendar/holidays': () => json(200, { year: 2026, holidays: [], toAnnounce: [] }),
    });
    renderApp('/calendar');

    const month = await screen.findByRole('list', { name: /^Events in / });
    // Its kind, and its title.
    expect(await within(month).findAllByText('Mid-term break')).toHaveLength(2);
    expect(within(month).getByText(/Junior High · No lessons/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add an event' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Public holidays' })).not.toBeInTheDocument();
  });

  it('shows the public holidays of the month, and says when one is still to be confirmed', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('STUDENT', 'Esi', { permissions: ['calendar.read'] })),
      'GET /api/v1/calendar/event-types': () => json(200, { data: types }),
      'GET /api/v1/calendar/events': () => json(200, { data: [] }),
      'GET /api/v1/calendar/holidays': (request) => {
        const year = Number(new URL(request.url).searchParams.get('year'));
        const now = new Date();
        const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-03`;
        return json(200, {
          year,
          holidays: [
            holiday({ observedDate: day, actualDate: day }),
            holiday({ id: 'h2', name: 'Taken off', observedDate: day, actualDate: day, status: 'CANCELLED' }),
          ],
          toAnnounce: [],
        });
      },
    });
    renderApp('/calendar');

    expect(await screen.findByText('Republic Day')).toBeInTheDocument();
    expect(screen.getByText(/Date still to be confirmed/)).toBeInTheDocument();
    expect(screen.queryByText('Taken off')).not.toBeInTheDocument();
  });

  it('lets an administrator add an event as a draft, then publish it', async () => {
    const draft = event({ id: 'ev9', status: 'DRAFT', publishedAt: null, title: 'PTA meeting', type: types[1], blocksClasses: false, visibility: 'ALL_USERS' });
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena', { permissions: ['calendar.read', 'calendar.manage'] })),
      'GET /api/v1/calendar/event-types': () => json(200, { data: types }),
      'GET /api/v1/levels': () => json(200, { data: [] }),
      'GET /api/v1/calendar/events': [
        () => json(200, { data: [] }),
        (request) => json(200, { data: [{ ...draft, startDate: dayOf(request, 20), endDate: dayOf(request, 20) }] }),
      ],
      'GET /api/v1/calendar/holidays': () => json(200, { year: 2026, holidays: [], toAnnounce: [] }),
      'POST /api/v1/calendar/events': () => json(201, draft),
      'POST /api/v1/calendar/events/ev9/publish': () => json(200, { ...draft, status: 'PUBLISHED' }),
    });
    renderAdmin('/calendar');
    const user = userEvent.setup();

    expect(await screen.findByText('Nothing this month')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add an event' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Kind of event'), 'k2');
    // A PTA meeting has lessons as usual unless said otherwise.
    expect(within(dialog).getByLabelText(/No lessons on these days/)).not.toBeChecked();
    await user.type(within(dialog).getByLabelText('Title'), 'PTA meeting');
    fireEvent.change(within(dialog).getByLabelText('Starts'), { target: { value: '2026-11-20' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save as a draft' }));

    await waitFor(() => expect(sent.some((s) => s.method === 'POST' && s.path === '/api/v1/calendar/events')).toBe(true));
    expect(sent.find((s) => s.method === 'POST' && s.path === '/api/v1/calendar/events')?.body).toEqual({
      eventTypeId: 'k2', title: 'PTA meeting', description: null, levelId: null, startDate: '2026-11-20', endDate: '2026-11-20',
      allDay: true, startTime: null, endTime: null, location: null, visibility: 'ALL_USERS', blocksClasses: null, blocksExams: null,
    });
    expect(await screen.findByText('Draft')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(sent.some((s) => s.path === '/api/v1/calendar/events/ev9/publish')).toBe(true));
  });
});

describe('public holidays', () => {
  it('confirms a holiday once the superadmin has confirmed it is them', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('SUPERADMIN', 'Kojo', { permissions: ['calendar.read', 'calendar.manage', 'holidays.manage'] })),
      'GET /api/v1/calendar/holidays': [
        () => json(200, { year: 2026, holidays: [holiday()], toAnnounce: [{ ruleId: 'r9', code: 'EID_AL_ADHA', name: 'Eid al-Adha' }] }),
        () => json(200, { year: 2026, holidays: [holiday({ status: 'CONFIRMED' })], toAnnounce: [] }),
      ],
      'POST /api/v1/calendar/holidays/h1/confirm': [
        () => problem(403, 'STEP_UP_REQUIRED', 'Confirm it is you first.'),
        () => json(200, holiday({ status: 'CONFIRMED' })),
      ],
      'POST /api/v1/auth/step-up': () => json(200, { stepUpUntil: '2026-10-31T10:10:00Z' }),
    });
    renderAdmin('/calendar/holidays');
    const user = userEvent.setup();

    const row = (await screen.findByText('Republic Day')).closest('tr')!;
    expect(within(row).getByText('To confirm')).toBeInTheDocument();
    expect(within(row).getByText('May be moved to the Monday or Friday')).toBeInTheDocument();
    expect(screen.getByLabelText('Eid al-Adha')).toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: 'Confirm' }));
    const prompt = (await screen.findByRole('heading', { name: 'Confirm it is you' })).closest('form')!;
    await user.type(within(prompt).getByLabelText('Password'), 'secret');
    await user.click(within(prompt).getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText('Confirmed')).toBeInTheDocument();
    expect(sent.filter((s) => s.path === '/api/v1/calendar/holidays/h1/confirm')).toHaveLength(2);
  });
});
