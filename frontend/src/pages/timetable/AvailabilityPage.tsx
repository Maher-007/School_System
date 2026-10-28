/**
 * A teacher's own times: when they cannot teach (the timetable never puts
 * a lesson then) and when they would rather not (it warns whoever places one).
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { api, call, type Schemas } from '../../api/client';
import { Button, Card, ErrorNotice, Loading, PageHeader, SelectInput, SuccessNotice, TextInput } from '../../components/ui';
import { dayName, hhmm } from './lookups';

interface Row {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  kind: 'UNAVAILABLE' | 'PREFER_NOT';
  reason: string;
}

const time = /^([01]\d|2[0-3]):[0-5]\d$/;

export function AvailabilityPage() {
  const queryClient = useQueryClient();
  const current = useQuery({ queryKey: ['me', 'unavailability'], queryFn: () => call(() => api.GET('/api/v1/me/unavailability')) });
  const [rows, setRows] = useState<Row[] | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (current.data && rows === null) {
      setRows(
        current.data.data.map((u: Schemas['UnavailabilityOut']) => ({
          dayOfWeek: u.dayOfWeek,
          startTime: hhmm(u.startTime),
          endTime: hhmm(u.endTime),
          kind: u.kind as Row['kind'],
          reason: u.reason ?? '',
        })),
      );
    }
  }, [current.data, rows]);
  const save = useMutation({
    mutationFn: () =>
      call(() =>
        api.PUT('/api/v1/me/unavailability', {
          body: {
            items: (rows ?? []).map((r) => ({
              dayOfWeek: r.dayOfWeek,
              startTime: r.startTime,
              endTime: r.endTime,
              kind: r.kind,
              reason: r.reason.trim() || null,
            })),
          },
        }),
      ),
    onSuccess: () => {
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ['me', 'unavailability'] });
    },
  });
  const valid = (rows ?? []).every((r) => time.test(r.startTime) && time.test(r.endTime) && r.endTime > r.startTime);
  const change = (i: number, key: keyof Row, value: string | number) => {
    setSaved(false);
    setRows((list) => (list ?? []).map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  };

  return (
    <>
      <PageHeader
        title="Times I cannot teach"
        description="The timetable never puts you in a lesson at a time you cannot teach, and warns whoever places one at a time you would rather not."
      />
      {current.isPending && <Loading />}
      <ErrorNotice error={current.error} onRetry={() => current.refetch()} />
      {rows && (
        <Card>
          <form
            className="space-y-3"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            {rows.length === 0 && <p className="text-sm text-slate-600">None: you can be timetabled at any time.</p>}
            {rows.map((r, i) => (
              <div key={i} className="grid items-end gap-2 sm:grid-cols-[9rem_6rem_6rem_10rem_1fr_auto]">
                <SelectInput label="Day" value={String(r.dayOfWeek)} onChange={(e) => change(i, 'dayOfWeek', Number(e.target.value))}>
                  {[1, 2, 3, 4, 5, 6].map((d) => (
                    <option key={d} value={d}>
                      {dayName(d)}
                    </option>
                  ))}
                </SelectInput>
                <TextInput label="From" value={r.startTime} onChange={(e) => change(i, 'startTime', e.target.value)} />
                <TextInput label="To" value={r.endTime} onChange={(e) => change(i, 'endTime', e.target.value)} />
                <SelectInput label="Kind" value={r.kind} onChange={(e) => change(i, 'kind', e.target.value)}>
                  <option value="UNAVAILABLE">Cannot teach</option>
                  <option value="PREFER_NOT">Rather not</option>
                </SelectInput>
                <TextInput label="Why (optional)" value={r.reason} onChange={(e) => change(i, 'reason', e.target.value)} />
                <Button
                  variant="dangerGhost"
                  onClick={() => {
                    setSaved(false);
                    setRows((list) => (list ?? []).filter((_, j) => j !== i));
                  }}
                  aria-label={`Remove ${dayName(r.dayOfWeek)} ${r.startTime}`}
                >
                  Remove
                </Button>
              </div>
            ))}
            <Button
              variant="ghost"
              onClick={() => {
                setSaved(false);
                setRows((list) => [...(list ?? []), { dayOfWeek: 1, startTime: '08:00', endTime: '09:00', kind: 'UNAVAILABLE', reason: '' }]);
              }}
            >
              Add a time
            </Button>
            {!valid && <p className="text-sm text-red-700">Times are HH:MM, and each must end after it starts.</p>}
            {saved && <SuccessNotice>Saved.</SuccessNotice>}
            <ErrorNotice error={save.error} />
            <Button type="submit" busy={save.isPending} disabled={!valid}>
              Save
            </Button>
          </form>
        </Card>
      )}
    </>
  );
}
