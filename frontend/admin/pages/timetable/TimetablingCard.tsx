/**
 * What a subject needs from the timetable, on the subject's own page: the
 * class it is for (what class clashes are checked on), how many periods a
 * week and in what lengths, the room it needs, and its option block if it
 * runs alongside other electives for parts of one class (A18).
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { api, call, type Schemas } from '../../../src/api/client';
import { Button, Card, ErrorNotice, Loading, SelectInput, SuccessNotice, TextInput } from '../../../src/components/ui';
import { useClasses } from '../../../src/lib/lookups';
import { ROOM_TYPES, roomTypeName, useRooms } from '../../../src/pages/timetable/lookups';

export function TimetablingCard({
  offeringId,
  levelId,
  academicYearId,
  editable,
}: {
  offeringId: string;
  levelId: string;
  academicYearId: string | undefined;
  editable: boolean;
}) {
  const queryClient = useQueryClient();
  const current = useQuery({
    queryKey: ['course-offerings', offeringId, 'timetabling'],
    queryFn: () =>
      call(() => api.GET('/api/v1/course-offerings/{offering_id}/timetabling', { params: { path: { offering_id: offeringId } } })),
  });
  const classes = useClasses(academicYearId);
  const rooms = useRooms();
  const [form, setForm] = useState<null | {
    classGroupId: string;
    periodsPerWeek: string;
    sessionLength: string;
    requiredRoomType: string;
    preferredRoomId: string;
    optionBlockCode: string;
  }>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const c = current.data;
    if (c && form === null) {
      setForm({
        classGroupId: c.classGroupIds[0] ?? '',
        periodsPerWeek: String(c.periodsPerWeek),
        sessionLength: String(c.sessionLength),
        requiredRoomType: c.requiredRoomType ?? '',
        preferredRoomId: c.preferredRoomId ?? '',
        optionBlockCode: c.optionBlockCode ?? '',
      });
    }
  }, [current.data, form]);
  const save = useMutation({
    mutationFn: () =>
      call(() =>
        api.PATCH('/api/v1/course-offerings/{offering_id}/timetabling', {
          params: { path: { offering_id: offeringId } },
          body: {
            classGroupIds: form!.classGroupId ? [form!.classGroupId] : [],
            periodsPerWeek: Number(form!.periodsPerWeek),
            sessionLength: Number(form!.sessionLength),
            requiredRoomType: (form!.requiredRoomType || null) as Schemas['OfferingTimetabling']['requiredRoomType'],
            preferredRoomId: form!.preferredRoomId || null,
            optionBlockCode: form!.optionBlockCode.trim() || null,
          },
        }),
      ),
    onSuccess: () => {
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: ['course-offerings', offeringId, 'timetabling'] });
      void queryClient.invalidateQueries({ queryKey: ['timetable'] });
    },
  });
  const set = (key: keyof NonNullable<typeof form>) => (e: { target: { value: string } }) => {
    setSaved(false);
    setForm((f) => (f ? { ...f, [key]: e.target.value } : f));
  };
  const periods = /^\d{1,2}$/.test(form?.periodsPerWeek ?? '') && Number(form?.periodsPerWeek) >= 1;
  const levelClasses = (classes.data?.data ?? []).filter((c) => c.levelId === levelId);

  return (
    <Card title="Timetabling">
      {current.isPending && <Loading />}
      <ErrorNotice error={current.error} />
      {form && (
        <form
          className="space-y-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <fieldset disabled={!editable} className="grid gap-4 sm:grid-cols-3">
            <SelectInput label="Class" value={form.classGroupId} onChange={set('classGroupId')}>
              <option value="">Not set</option>
              {levelClasses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SelectInput>
            <TextInput
              label="Periods a week"
              inputMode="numeric"
              value={form.periodsPerWeek}
              onChange={set('periodsPerWeek')}
              error={periods ? undefined : 'A whole number, 1 or more'}
            />
            <SelectInput label="Lessons of" value={form.sessionLength} onChange={set('sessionLength')}>
              <option value="1">1 period</option>
              <option value="2">2 periods (double)</option>
              <option value="3">3 periods</option>
            </SelectInput>
            <SelectInput label="Needs a" value={form.requiredRoomType} onChange={set('requiredRoomType')}>
              <option value="">Any room</option>
              {ROOM_TYPES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </SelectInput>
            <SelectInput label="Usual room" value={form.preferredRoomId} onChange={set('preferredRoomId')}>
              <option value="">None</option>
              {rooms.data?.data.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code} {r.name} · {roomTypeName(r.roomType)}
                </option>
              ))}
            </SelectInput>
            <TextInput
              label="Option block (electives)"
              value={form.optionBlockCode}
              onChange={set('optionBlockCode')}
              hint="Same code: may run at the same time for one class."
            />
          </fieldset>
          {saved && <SuccessNotice>Saved.</SuccessNotice>}
          <ErrorNotice error={save.error} />
          {editable && (
            <Button type="submit" busy={save.isPending} disabled={!periods}>
              Save
            </Button>
          )}
        </form>
      )}
    </Card>
  );
}
