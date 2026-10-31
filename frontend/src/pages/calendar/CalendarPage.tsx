/**
 * The school calendar: a month at a time, its public holidays and events.
 *
 * Everyone reads it. Administrators add events, which stay drafts nobody else
 * sees until they are published; a published event is cancelled rather than
 * deleted, because people were told of it. An event with no lessons (a
 * mid-term break, a closure) takes its days off every register, as a public
 * holiday does. The holidays themselves are the superadmin's, on their own page.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, call, type Schemas } from '../../api/client';
import { ApiError } from '../../api/errors';
import { useCan } from '../../auth/AuthProvider';
import { Dialog } from '../../components/Dialog';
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
  TextArea,
  TextInput,
} from '../../components/ui';
import { formatDate, formatTime } from '../../lib/format';

type CalendarEvent = Schemas['EventOut'];
type EventType = Schemas['EventTypeOut'];
type Holiday = Schemas['HolidayOut'];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const VISIBILITY: [string, string][] = [
  ['ALL_USERS', 'Everyone who signs in'],
  ['PUBLIC', 'Everyone, and the public website'],
  ['STAFF_ONLY', 'Staff only'],
];

/** "2026-11" for the month that holds today. */
function thisMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function shift(month: string, by: number): string {
  const [y = 0, m = 1] = month.split('-').map(Number);
  const moved = new Date(y, m - 1 + by, 1);
  return `${moved.getFullYear()}-${String(moved.getMonth() + 1).padStart(2, '0')}`;
}

function lastDay(month: string): string {
  const [y = 0, m = 1] = month.split('-').map(Number);
  return `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
}

function monthName(month: string): string {
  const [y = 0, m = 1] = month.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

/** "Wed 28 Oct 2026". */
export function dayLabel(date: string): string {
  return `${WEEKDAYS[new Date(`${date}T12:00:00`).getDay()]} ${formatDate(date)}`;
}

type Item = { key: string; date: string; holiday?: Holiday; event?: CalendarEvent };

export function CalendarPage() {
  const can = useCan();
  const manage = can('calendar.manage');
  const [month, setMonth] = useState(thisMonth);
  const [editing, setEditing] = useState<CalendarEvent | 'new' | null>(null);
  const from = `${month}-01`;
  const to = lastDay(month);
  const year = Number(month.slice(0, 4));

  const types = useQuery({
    queryKey: ['calendar', 'event-types'],
    queryFn: () => call(() => api.GET('/api/v1/calendar/event-types')),
  });
  const events = useQuery({
    queryKey: ['calendar', 'events', { from, to, manage }],
    queryFn: () => call(() => api.GET('/api/v1/calendar/events', { params: { query: { from, to, includeDrafts: manage } } })),
  });
  const holidays = useQuery({
    queryKey: ['calendar', 'holidays', year],
    queryFn: () => call(() => api.GET('/api/v1/calendar/holidays', { params: { query: { year } } })),
  });

  const items: Item[] = [
    ...(holidays.data?.holidays ?? [])
      .filter((h) => h.status !== 'CANCELLED' && h.observedDate >= from && h.observedDate <= to)
      .map((h): Item => ({ key: h.id, date: h.observedDate, holiday: h })),
    // An event that began last month is shown on this month's first day.
    ...(events.data?.data ?? []).map((e): Item => ({ key: e.id, date: e.startDate < from ? from : e.startDate, event: e })),
  ].sort((a, b) => a.date.localeCompare(b.date) || Number(!a.holiday) - Number(!b.holiday));
  const days = [...new Set(items.map((i) => i.date))];
  const loading = events.isPending || holidays.isPending;

  return (
    <>
      <PageHeader
        title="Calendar"
        description="Public holidays and the school's events. Days with no lessons are taken off every register."
        actions={
          <>
            {can('holidays.manage') && (
              <Link to="/calendar/holidays" className="self-center text-sm font-semibold text-brand-700 hover:underline">
                Public holidays
              </Link>
            )}
            {manage && types.data && <Button onClick={() => setEditing('new')}>Add an event</Button>}
          </>
        }
      />

      <Card
        title={monthName(month)}
        actions={
          <>
            <Button variant="ghost" onClick={() => setMonth((m) => shift(m, -1))}>
              ‹ Previous
            </Button>
            {month !== thisMonth() && (
              <Button variant="ghost" onClick={() => setMonth(thisMonth())}>
                This month
              </Button>
            )}
            <Button variant="ghost" onClick={() => setMonth((m) => shift(m, 1))}>
              Next ›
            </Button>
          </>
        }
      >
        {loading && <Loading />}
        <ErrorNotice error={events.error ?? holidays.error} onRetry={() => void events.refetch().then(() => holidays.refetch())} />
        {!loading && days.length === 0 && (
          <EmptyState title="Nothing this month">
            {manage ? 'Add an event, such as a mid-term break or a PTA meeting.' : 'No holidays or events.'}
          </EmptyState>
        )}
        {days.length > 0 && (
          <ul className="divide-y divide-slate-100" aria-label={`Events in ${monthName(month)}`}>
            {days.map((day) => (
              <li key={day} className="grid gap-2 py-3 sm:grid-cols-[10rem_1fr]">
                <div className="text-sm font-semibold text-slate-900">{dayLabel(day)}</div>
                <div className="space-y-3">
                  {items
                    .filter((i) => i.date === day)
                    .map((i) =>
                      i.holiday ? (
                        <HolidayItem key={i.key} holiday={i.holiday} />
                      ) : (
                        <EventItem key={i.key} event={i.event!} manage={manage} onEdit={() => setEditing(i.event!)} />
                      ),
                    )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {editing && types.data && (
        <EventDialog event={editing === 'new' ? null : editing} types={types.data.data} onClose={() => setEditing(null)} />
      )}
    </>
  );
}

function HolidayItem({ holiday }: { holiday: Holiday }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <Badge tone="red">Public holiday</Badge>
      <span className="font-medium text-slate-900">{holiday.name}</span>
      {holiday.observedDate !== holiday.actualDate && (
        <span className="text-sm text-slate-600">(for {formatDate(holiday.actualDate)})</span>
      )}
      <span className="text-sm text-slate-600">· No lessons</span>
      {holiday.status === 'PROVISIONAL' && <span className="text-sm text-amber-800">· Date still to be confirmed</span>}
    </div>
  );
}

function EventItem({ event, manage, onEdit }: { event: CalendarEvent; manage: boolean; onEdit: () => void }) {
  const queryClient = useQueryClient();
  const act = useMutation({
    mutationFn: (action: 'publish' | 'cancel' | 'delete') =>
      call(() => {
        const path = { params: { path: { event_id: event.id } } };
        if (action === 'publish') return api.POST('/api/v1/calendar/events/{event_id}/publish', path);
        if (action === 'cancel') return api.POST('/api/v1/calendar/events/{event_id}/cancel', path);
        return api.DELETE('/api/v1/calendar/events/{event_id}', path);
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['calendar'] }),
  });
  const span = event.endDate !== event.startDate ? `${formatDate(event.startDate)} to ${formatDate(event.endDate)}` : null;
  const when = event.allDay ? null : `${formatTime(event.startTime)}–${formatTime(event.endTime)}`;
  const cancelled = event.status === 'CANCELLED';
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <Badge tone={event.type.colourToken}>{event.type.name}</Badge>
        <span className={`font-medium text-slate-900 ${cancelled ? 'line-through' : ''}`}>{event.title}</span>
        {event.status !== 'PUBLISHED' && <Badge status={event.status}>{cancelled ? 'Cancelled' : 'Draft'}</Badge>}
      </div>
      <p className="mt-0.5 text-sm text-slate-600">
        {[span, when, event.levelName ?? 'Whole school', event.location, event.blocksClasses && !cancelled ? 'No lessons' : null]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {event.description && <p className="mt-1 text-sm text-slate-700">{event.description}</p>}
      {manage && !cancelled && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="secondary" onClick={onEdit}>
            Edit
          </Button>
          {event.status === 'DRAFT' ? (
            <>
              <Button busy={act.isPending && act.variables === 'publish'} onClick={() => act.mutate('publish')}>
                Publish
              </Button>
              <Button variant="ghost" busy={act.isPending && act.variables === 'delete'} onClick={() => act.mutate('delete')}>
                Delete draft
              </Button>
            </>
          ) : (
            <Button variant="ghost" busy={act.isPending && act.variables === 'cancel'} onClick={() => act.mutate('cancel')}>
              Cancel the event
            </Button>
          )}
        </div>
      )}
      <ErrorNotice error={act.error} />
    </div>
  );
}

function EventDialog({ event, types, onClose }: { event: CalendarEvent | null; types: EventType[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const levels = useQuery({ queryKey: ['levels'], queryFn: () => call(() => api.GET('/api/v1/levels')) });
  const [typeId, setTypeId] = useState(event?.type.id ?? types[0]?.id ?? '');
  const [title, setTitle] = useState(event?.title ?? '');
  const [levelId, setLevelId] = useState(event?.levelId ?? '');
  const [startDate, setStartDate] = useState(event?.startDate ?? '');
  const [endDate, setEndDate] = useState(event?.endDate ?? '');
  const [allDay, setAllDay] = useState(event?.allDay ?? true);
  const [startTime, setStartTime] = useState(event?.startTime?.slice(0, 5) ?? '09:00');
  const [endTime, setEndTime] = useState(event?.endTime?.slice(0, 5) ?? '10:00');
  const [location, setLocation] = useState(event?.location ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  // Null: as the kind of event says, until someone decides otherwise.
  const [visibility, setVisibility] = useState<string | null>(event?.visibility ?? null);
  const [noLessons, setNoLessons] = useState<boolean | null>(event?.blocksClassesOverride ?? null);
  const kind = types.find((t) => t.id === typeId);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        eventTypeId: typeId,
        title: title.trim(),
        description: description.trim() || null,
        levelId: levelId || null,
        startDate,
        endDate: endDate || startDate,
        allDay,
        startTime: allDay ? null : startTime,
        endTime: allDay ? null : endTime,
        location: location.trim() || null,
        visibility: visibility ?? kind?.defaultVisibility ?? 'ALL_USERS',
        // A timed event never stops lessons or exams.
        blocksClasses: allDay ? noLessons : false,
        blocksExams: allDay ? null : false,
      } as Schemas['EventIn'];
      return call(() =>
        event
          ? api.PATCH('/api/v1/calendar/events/{event_id}', { params: { path: { event_id: event.id } }, body })
          : api.POST('/api/v1/calendar/events', { body }),
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['calendar'] });
      onClose();
    },
  });
  const error = save.error instanceof ApiError ? save.error : null;

  return (
    <Dialog open title={event ? `Change ${event.title}` : 'Add an event'} onClose={onClose} wide>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <SelectInput label="Kind of event" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </SelectInput>
        <TextInput label="Title" required value={title} onChange={(e) => setTitle(e.target.value)} error={error?.fieldError('title')} />
        <SelectInput label="For" value={levelId} onChange={(e) => setLevelId(e.target.value)}>
          <option value="">The whole school</option>
          {(levels.data?.data ?? []).map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectInput>
        <SelectInput label="Who sees it" value={visibility ?? kind?.defaultVisibility ?? 'ALL_USERS'} onChange={(e) => setVisibility(e.target.value)}>
          {VISIBILITY.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectInput>
        <TextInput
          label="Starts"
          type="date"
          required
          value={startDate}
          onChange={(e) => {
            setStartDate(e.target.value);
            if (!endDate || endDate < e.target.value) setEndDate(e.target.value);
          }}
          error={error?.fieldError('startDate')}
        />
        <TextInput label="Ends" type="date" required value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} error={error?.fieldError('endDate')} />
        <div className="sm:col-span-2">
          <Checkbox label="All day" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
        </div>
        {!allDay && (
          <>
            <TextInput label="From" type="time" required value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            <TextInput label="Until" type="time" required value={endTime} onChange={(e) => setEndTime(e.target.value)} />
          </>
        )}
        <div className="sm:col-span-2">
          {allDay ? (
            <Checkbox
              label="No lessons on these days"
              hint={kind ? `${kind.name}: ${kind.blocksClasses ? 'no lessons' : 'lessons as usual'}, unless you say otherwise.` : undefined}
              checked={noLessons ?? kind?.blocksClasses ?? false}
              onChange={(e) => setNoLessons(e.target.checked === kind?.blocksClasses ? null : e.target.checked)}
            />
          ) : (
            <p className="text-sm text-slate-600">An event with times does not stop lessons. Make it all day for that.</p>
          )}
        </div>
        <TextInput label="Where (optional)" value={location} onChange={(e) => setLocation(e.target.value)} />
        <div className="sm:col-span-2">
          <TextArea label="Details (optional)" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <ErrorNotice error={save.error} shownFields={['title', 'startDate', 'endDate']} />
        </div>
        <div className="flex gap-3 sm:col-span-2">
          <Button type="submit" busy={save.isPending}>
            {event ? 'Save changes' : 'Save as a draft'}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
