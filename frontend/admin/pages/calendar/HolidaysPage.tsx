/**
 * Public holidays, a year at a time: the superadmin's, because every
 * timetable and register in the school follows them.
 *
 * Most are worked out from Ghana's rules (Appendix A of the schema): a
 * weekend holiday moves to the next free weekday, and a Tuesday to Thursday
 * one the President may move stays "to confirm" until checked against the
 * Ministry's list. The Eids and Shaqq Day are announced each year, so their
 * dates are entered here. A date still to be confirmed already has no lessons.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, call, type Schemas } from '../../../src/api/client';
import { Dialog } from '../../../src/components/Dialog';
import { needsStepUp, StepUpPrompt } from '../../../src/components/StepUp';
import { Badge, Button, Card, Checkbox, EmptyState, ErrorNotice, Loading, PageHeader, SelectInput, Table, TextInput, td, th } from '../../../src/components/ui';
import { formatDate } from '../../../src/lib/format';
import { dayLabel } from '../../../src/pages/calendar/CalendarPage';

type Holiday = Schemas['HolidayOut'];

const STATUS: Record<string, string> = {
  COMPUTED: 'Worked out',
  PROVISIONAL: 'To confirm',
  CONFIRMED: 'Confirmed',
  CANCELLED: 'Taken off',
};

const WHY = 'Public holidays decide which days have lessons for the whole school.';

/** Runs a change, and when it needs a fresh step-up, asks and runs it again. */
function useGuarded() {
  const [again, setAgain] = useState<(() => void) | null>(null);
  const prompt = again && (
    <div className="mb-6">
      <StepUpPrompt
        reason={WHY}
        onConfirmed={() => {
          setAgain(null);
          again();
        }}
      />
    </div>
  );
  return { prompt, retryAfterStepUp: (run: () => void) => (error: unknown) => needsStepUp(error) && setAgain(() => run) };
}

export function HolidaysPage() {
  const queryClient = useQueryClient();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [moving, setMoving] = useState<Holiday | null>(null);
  const { prompt, retryAfterStepUp } = useGuarded();

  const shown = useQuery({
    queryKey: ['calendar', 'holidays', year],
    queryFn: () => call(() => api.GET('/api/v1/calendar/holidays', { params: { query: { year } } })),
  });
  const done = () => void queryClient.invalidateQueries({ queryKey: ['calendar'] });

  const recompute = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/calendar/holidays/recompute', { params: { query: { year } } })),
    onSuccess: done,
    onError: retryAfterStepUp(() => recompute.mutate()),
  });
  const confirm = useMutation({
    mutationFn: (id: string) =>
      call(() => api.POST('/api/v1/calendar/holidays/{holiday_id}/confirm', { params: { path: { holiday_id: id } }, body: {} })),
    onSuccess: done,
    onError: (error, id) => retryAfterStepUp(() => confirm.mutate(id))(error),
  });
  const remove = useMutation({
    mutationFn: (id: string) => call(() => api.DELETE('/api/v1/calendar/holidays/{holiday_id}', { params: { path: { holiday_id: id } } })),
    onSuccess: done,
    onError: (error, id) => retryAfterStepUp(() => remove.mutate(id))(error),
  });
  const failed = [recompute.error, confirm.error, remove.error].find((e) => e && !needsStepUp(e));

  return (
    <>
      <PageHeader
        title="Public holidays"
        description={
          <>
            Worked out from Ghana&rsquo;s rules, with the announced ones entered each year. No day off has lessons, even
            before it is confirmed. <Link to="/calendar" className="font-semibold text-brand-700 hover:underline">Back to the calendar</Link>
          </>
        }
        actions={
          <SelectInput label="Year" hideLabel value={String(year)} onChange={(e) => setYear(Number(e.target.value))}>
            {[thisYear - 1, thisYear, thisYear + 1, thisYear + 2].map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </SelectInput>
        }
      />
      {prompt}
      {failed && (
        <div className="mb-6">
          <ErrorNotice error={failed} />
        </div>
      )}

      <Card
        title={`Holidays in ${year}`}
        actions={
          <Button variant="ghost" busy={recompute.isPending} onClick={() => recompute.mutate()}>
            Work the year out again
          </Button>
        }
      >
        {shown.isPending && <Loading />}
        <ErrorNotice error={shown.error} onRetry={() => shown.refetch()} />
        {shown.data && shown.data.holidays.length === 0 && <EmptyState title="No holidays yet">There are no rules in force for {year}.</EmptyState>}
        {shown.data && shown.data.holidays.length > 0 && (
          <Table
            head={
              <tr>
                <th className={th}>Holiday</th>
                <th className={th}>Day off</th>
                <th className={th}>Status</th>
                <th className={th} />
              </tr>
            }
          >
            {shown.data.holidays.map((h) => {
              const off = h.status === 'CANCELLED';
              return (
                <tr key={h.id} className={off ? 'text-slate-500' : undefined}>
                  <td className={td}>
                    <span className={off ? 'line-through' : 'font-medium text-slate-900'}>{h.name}</span>
                    {h.source === 'ADMIN_DECLARED' && <span className="block text-xs text-slate-500">Declared</span>}
                    {h.notes && <span className="block text-xs text-slate-500">{h.notes}</span>}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {dayLabel(h.observedDate)}
                    {h.observedDate !== h.actualDate && <span className="block text-xs text-slate-500">for {formatDate(h.actualDate)}</span>}
                  </td>
                  <td className={td}>
                    <Badge status={h.status}>{STATUS[h.status] ?? h.status}</Badge>
                    {h.movable && h.status === 'PROVISIONAL' && <span className="block text-xs text-slate-500">May be moved to the Monday or Friday</span>}
                  </td>
                  <td className={`${td} text-right`}>
                    {!off && (
                      <div className="flex flex-wrap justify-end gap-2">
                        {h.status !== 'CONFIRMED' && (
                          <Button variant="secondary" busy={confirm.isPending && confirm.variables === h.id} onClick={() => confirm.mutate(h.id)}>
                            Confirm
                          </Button>
                        )}
                        <Button variant="ghost" onClick={() => setMoving(h)}>
                          Move
                        </Button>
                        <Button variant="ghost" busy={remove.isPending && remove.variables === h.id} onClick={() => remove.mutate(h.id)}>
                          Take off
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>

      {shown.data && shown.data.toAnnounce.length > 0 && (
        <Card title="Still to be announced" className="mt-6">
          <p className="mb-4 text-sm text-slate-600">
            Their dates come from the announcement each year. Enter an expected date as provisional to keep lessons off it until then.
          </p>
          <div className="space-y-4">
            {shown.data.toAnnounce.map((a) => (
              <Announce key={a.ruleId} ruleId={a.ruleId} name={a.name} year={year} guard={retryAfterStepUp} />
            ))}
          </div>
        </Card>
      )}

      <Card title="A holiday declared for one year" className="mt-6">
        <Declare year={year} guard={retryAfterStepUp} />
      </Card>

      {moving && <MoveHoliday holiday={moving} onClose={() => setMoving(null)} />}
    </>
  );
}

type Guard = (run: () => void) => (error: unknown) => void;

function Announce({ ruleId, name, year, guard }: { ruleId: string; name: string; year: number; guard: Guard }) {
  const queryClient = useQueryClient();
  const [date, setDate] = useState('');
  const [provisional, setProvisional] = useState(false);
  const enter = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/calendar/holidays', { body: { ruleId, date, provisional } })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['calendar'] }),
    onError: guard(() => enter.mutate()),
  });
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        enter.mutate();
      }}
    >
      <TextInput label={name} type="date" required min={`${year}-01-01`} max={`${year}-12-31`} value={date} onChange={(e) => setDate(e.target.value)} />
      <div className="pb-2">
        <Checkbox label="Not yet announced" checked={provisional} onChange={(e) => setProvisional(e.target.checked)} />
      </div>
      <Button type="submit" variant="secondary" busy={enter.isPending}>
        Add {name}
      </Button>
      {!!enter.error && !needsStepUp(enter.error) && (
        <div className="w-full">
          <ErrorNotice error={enter.error} />
        </div>
      )}
    </form>
  );
}

function Declare({ year, guard }: { year: number; guard: Guard }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [date, setDate] = useState('');
  const declare = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/calendar/holidays', { body: { name: name.trim(), date, provisional: false } })),
    onSuccess: () => {
      setName('');
      setDate('');
      void queryClient.invalidateQueries({ queryKey: ['calendar'] });
    },
    onError: guard(() => declare.mutate()),
  });
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        declare.mutate();
      }}
    >
      <TextInput label="Name" required value={name} onChange={(e) => setName(e.target.value)} />
      <TextInput label="Date" type="date" required min={`${year}-01-01`} max={`${year}-12-31`} value={date} onChange={(e) => setDate(e.target.value)} />
      <Button type="submit" variant="secondary" busy={declare.isPending}>
        Add the holiday
      </Button>
      {!!declare.error && !needsStepUp(declare.error) && (
        <div className="w-full">
          <ErrorNotice error={declare.error} shownFields={['name', 'date']} />
        </div>
      )}
    </form>
  );
}

function MoveHoliday({ holiday, onClose }: { holiday: Holiday; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [date, setDate] = useState(holiday.observedDate);
  const [confirmed, setConfirmed] = useState(true);
  const [notes, setNotes] = useState(holiday.notes ?? '');
  const move = useMutation({
    mutationFn: () => {
      const path = { params: { path: { holiday_id: holiday.id } } };
      const body = { observedDate: date, notes: notes.trim() || null };
      return call(() =>
        confirmed
          ? api.POST('/api/v1/calendar/holidays/{holiday_id}/confirm', { ...path, body })
          : api.PATCH('/api/v1/calendar/holidays/{holiday_id}', { ...path, body }),
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['calendar'] });
      onClose();
    },
  });
  return (
    <Dialog open title={`Move ${holiday.name}`} onClose={onClose}>
      {/* Asked here rather than on the page, which the open dialog covers. */}
      {needsStepUp(move.error) ? (
        <StepUpPrompt reason={WHY} onConfirmed={() => move.mutate()} />
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            move.mutate();
          }}
        >
          <p className="text-sm text-slate-600">
            {holiday.name} is on {formatDate(holiday.actualDate)}. Its day off can move by up to a week, as the President may move a
            midweek holiday to the Monday or Friday.
          </p>
          <TextInput label="Day off" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          <TextInput label="Notes (optional)" hint="Such as the announcement it comes from" value={notes} onChange={(e) => setNotes(e.target.value)} />
          <Checkbox label="Checked against the Ministry's list" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <ErrorNotice error={move.error} />
          <div className="flex gap-3">
            <Button type="submit" busy={move.isPending}>
              Save
            </Button>
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
