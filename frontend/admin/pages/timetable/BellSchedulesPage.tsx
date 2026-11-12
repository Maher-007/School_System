/**
 * Bell schedules: a level's school day, period by period. Built as one day
 * and copied to the days it applies to; the database refuses two slots that
 * overlap. Once a timetable is built on a schedule its slots are fixed:
 * change the day by making a new schedule.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, call, type Schemas } from '../../../src/api/client';
import { Dialog } from '../../../src/components/Dialog';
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
  Table,
  TextInput,
  td,
  th,
} from '../../../src/components/ui';
import { humanise } from '../../../src/lib/format';
import { useLevels } from '../../../src/lib/lookups';
import { bands, dayName, hhmm, useBellSchedules, WEEKDAYS } from '../../../src/pages/timetable/lookups';

type Schedule = Schemas['BellScheduleOut'];

export function BellSchedulesPage() {
  const levels = useLevels();
  const [levelId, setLevelId] = useState('');
  const [adding, setAdding] = useState(false);
  const schedules = useBellSchedules(levelId || undefined);
  const levelName = (id: string) => levels.data?.data.find((l) => l.id === id)?.name ?? '';

  return (
    <>
      <PageHeader
        title="Bell schedules"
        description="Each level's school day: its periods, breaks and assembly. Lessons are placed on teaching periods."
        actions={<Button onClick={() => setAdding(true)}>New schedule</Button>}
      />
      <div className="mb-4 w-56">
        <SelectInput label="Level" value={levelId} onChange={(e) => setLevelId(e.target.value)}>
          <option value="">Every level</option>
          {levels.data?.data.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectInput>
      </div>
      {schedules.isPending && <Loading />}
      <ErrorNotice error={schedules.error} onRetry={() => schedules.refetch()} />
      {schedules.data && schedules.data.data.length === 0 && (
        <EmptyState title="No bell schedules yet">Make one for each level before starting its timetable.</EmptyState>
      )}
      <div className="space-y-6">
        {schedules.data?.data.map((s) => <ScheduleCard key={s.id} schedule={s} levelName={levelName(s.levelId)} />)}
      </div>
      <Dialog open={adding} title="New bell schedule" onClose={() => setAdding(false)} wide>
        {adding && <NewSchedule levels={levels.data?.data ?? []} onDone={() => setAdding(false)} />}
      </Dialog>
    </>
  );
}

function ScheduleCard({ schedule: s, levelName }: { schedule: Schedule; levelName: string }) {
  const days = [...new Set(s.slots.map((x) => x.dayOfWeek))].sort();
  return (
    <Card title={`${s.name} · ${levelName}`} actions={<>{s.isDefault && <Badge status="ACTIVE">Default</Badge>}{s.inUse && <Badge>In use</Badge>}</>}>
      <Table
        head={
          <tr>
            <th className={th}>Time</th>
            {days.map((d) => (
              <th key={d} className={th}>
                {dayName(d).slice(0, 3)}
              </th>
            ))}
          </tr>
        }
      >
        {bands(s.slots).map((band) => (
          <tr key={band.startTime}>
            <td className={`${td} whitespace-nowrap tabular-nums`}>
              {hhmm(band.startTime)}–{hhmm(band.endTime)}
            </td>
            {days.map((d) => {
              const slot = s.slots.find((x) => x.dayOfWeek === d && x.startTime === band.startTime && x.endTime === band.endTime);
              return (
                <td key={d} className={`${td} text-xs ${slot && slot.slotType !== 'TEACHING' ? 'text-slate-500' : ''}`}>
                  {slot ? (slot.label ?? humanise(slot.slotType)) : '—'}
                </td>
              );
            })}
          </tr>
        ))}
      </Table>
    </Card>
  );
}

interface Row {
  startTime: string;
  endTime: string;
  slotType: Schemas['SlotIn']['slotType'];
  label: string;
}

const STARTER: Row[] = [
  { startTime: '07:30', endTime: '08:00', slotType: 'ASSEMBLY', label: 'Assembly' },
  { startTime: '08:00', endTime: '08:40', slotType: 'TEACHING', label: 'Period 1' },
  { startTime: '08:40', endTime: '09:20', slotType: 'TEACHING', label: 'Period 2' },
  { startTime: '09:20', endTime: '10:00', slotType: 'TEACHING', label: 'Period 3' },
  { startTime: '10:00', endTime: '10:30', slotType: 'BREAK', label: 'Break' },
  { startTime: '10:30', endTime: '11:10', slotType: 'TEACHING', label: 'Period 4' },
  { startTime: '11:10', endTime: '11:50', slotType: 'TEACHING', label: 'Period 5' },
  { startTime: '11:50', endTime: '12:30', slotType: 'TEACHING', label: 'Period 6' },
  { startTime: '12:30', endTime: '13:10', slotType: 'LUNCH', label: 'Lunch' },
  { startTime: '13:10', endTime: '13:50', slotType: 'TEACHING', label: 'Period 7' },
  { startTime: '13:50', endTime: '14:30', slotType: 'TEACHING', label: 'Period 8' },
];

const KINDS = [
  ['TEACHING', 'Teaching'],
  ['BREAK', 'Break'],
  ['ASSEMBLY', 'Assembly'],
  ['LUNCH', 'Lunch'],
  ['OTHER', 'Other'],
] as const;

function NewSchedule({ levels, onDone }: { levels: Schemas['LevelOut'][]; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('School day');
  const [levelId, setLevelId] = useState(levels[0]?.id ?? '');
  const [isDefault, setDefault] = useState(true);
  const [days, setDays] = useState<number[]>(WEEKDAYS);
  const [rows, setRows] = useState<Row[]>(STARTER);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  const valid =
    rows.length > 0 &&
    rows.every((r) => time.test(r.startTime) && time.test(r.endTime) && r.endTime > r.startTime) &&
    rows.every((r, i) => i === 0 || r.startTime >= rows[i - 1]!.endTime);
  const create = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/bell-schedules', {
          body: {
            levelId,
            name: name.trim(),
            isDefault,
            slots: days.flatMap((dayOfWeek) =>
              rows.map((r) => ({ dayOfWeek, startTime: r.startTime, endTime: r.endTime, slotType: r.slotType, label: r.label.trim() || null })),
            ),
          },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['bell-schedules'] });
      onDone();
    },
  });
  const change = (i: number, key: keyof Row, value: string) =>
    setRows((list) => list.map((r, j) => (j === i ? { ...r, [key]: value } : r)));

  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <TextInput label="Name" required value={name} onChange={(e) => setName(e.target.value)} />
        <SelectInput label="Level" value={levelId} onChange={(e) => setLevelId(e.target.value)}>
          {levels.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </SelectInput>
        <div className="pt-6">
          <Checkbox label="The level's default" checked={isDefault} onChange={(e) => setDefault(e.target.checked)} />
        </div>
      </div>
      <fieldset>
        <legend className="text-sm font-medium text-slate-700">Days</legend>
        <div className="mt-1 flex flex-wrap gap-4">
          {[1, 2, 3, 4, 5, 6].map((d) => (
            <Checkbox
              key={d}
              label={dayName(d)}
              checked={days.includes(d)}
              onChange={(e) => setDays((list) => (e.target.checked ? [...list, d].sort() : list.filter((x) => x !== d)))}
            />
          ))}
        </div>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-slate-700">The day, in order</legend>
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[6rem_6rem_9rem_1fr_auto] items-end gap-2">
            <TextInput label={`Slot ${i + 1} starts`} hideLabel={i > 0} value={r.startTime} onChange={(e) => change(i, 'startTime', e.target.value)} />
            <TextInput label={`Slot ${i + 1} ends`} hideLabel={i > 0} value={r.endTime} onChange={(e) => change(i, 'endTime', e.target.value)} />
            <SelectInput label={`Slot ${i + 1} kind`} hideLabel={i > 0} value={r.slotType} onChange={(e) => change(i, 'slotType', e.target.value)}>
              {KINDS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </SelectInput>
            <TextInput label={`Slot ${i + 1} label`} hideLabel={i > 0} value={r.label} onChange={(e) => change(i, 'label', e.target.value)} />
            <Button variant="dangerGhost" onClick={() => setRows((list) => list.filter((_, j) => j !== i))} aria-label={`Remove slot ${i + 1}`}>
              Remove
            </Button>
          </div>
        ))}
        <Button
          variant="ghost"
          onClick={() => {
            const last = rows[rows.length - 1];
            setRows((list) => [...list, { startTime: last?.endTime ?? '08:00', endTime: '', slotType: 'TEACHING', label: '' }]);
          }}
        >
          Add a slot
        </Button>
        {!valid && <p className="text-sm text-red-700">Times are HH:MM, each slot ends after it starts and before the next begins.</p>}
      </fieldset>
      <ErrorNotice error={create.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={create.isPending} disabled={!valid || !levelId || days.length === 0 || name.trim().length < 2}>
          Make the schedule
        </Button>
      </div>
    </form>
  );
}
