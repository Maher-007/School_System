/**
 * Rooms: where lessons can happen. A shared space (a sports field) takes
 * several classes at once, so it is never double-booked; any other room
 * holds one lesson at a time, and the timetable refuses a class too big for it.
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
import { ROOM_TYPES, roomTypeName, useRooms } from '../../../src/pages/timetable/lookups';

type Room = Schemas['RoomOut'];

export function RoomsPage() {
  const [showOff, setShowOff] = useState(false);
  const [editing, setEditing] = useState<Room | 'new' | null>(null);
  const rooms = useRooms(showOff);

  return (
    <>
      <PageHeader
        title="Rooms"
        description="Where lessons happen. The timetable never puts two lessons in one room at once, nor a class in a room too small for it."
        actions={<Button onClick={() => setEditing('new')}>Add a room</Button>}
      />
      <div className="mb-4">
        <Checkbox label="Show rooms no longer in use" checked={showOff} onChange={(e) => setShowOff(e.target.checked)} />
      </div>
      {rooms.isPending && <Loading />}
      <ErrorNotice error={rooms.error} onRetry={() => rooms.refetch()} />
      {rooms.data && rooms.data.data.length === 0 && (
        <EmptyState title="No rooms yet">
          Rooms are optional: a school that does not plan rooms can timetable without them.
        </EmptyState>
      )}
      {rooms.data && rooms.data.data.length > 0 && (
        <Card>
          <Table
            head={
              <tr>
                <th className={th}>Room</th>
                <th className={th}>Kind</th>
                <th className={`${th} text-right`}>Seats</th>
                <th className={th}>
                  <span className="sr-only">Change</span>
                </th>
              </tr>
            }
          >
            {rooms.data.data.map((r) => (
              <tr key={r.id} className={r.isActive ? '' : 'text-slate-400'}>
                <td className={td}>
                  <span className="font-mono text-xs">{r.code}</span> <span className="font-medium">{r.name}</span>{' '}
                  {r.isSharedSpace && <Badge>Shared space</Badge>} {!r.isActive && <Badge status="CANCELLED">Not in use</Badge>}
                  {r.building && <span className="block text-xs text-slate-500">{r.building}</span>}
                </td>
                <td className={td}>{roomTypeName(r.roomType)}</td>
                <td className={`${td} text-right tabular-nums`}>{r.capacity}</td>
                <td className={`${td} text-right`}>
                  <Button variant="ghost" onClick={() => setEditing(r)} aria-label={`Change ${r.code}`}>
                    Change
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      <Dialog
        open={editing !== null}
        title={editing === 'new' ? 'Add a room' : `Change ${editing?.code ?? 'room'}`}
        onClose={() => setEditing(null)}
      >
        {editing && <RoomForm room={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      </Dialog>
    </>
  );
}

function RoomForm({ room, onDone }: { room: Room | null; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    code: room?.code ?? '',
    name: room?.name ?? '',
    building: room?.building ?? '',
    roomType: (room?.roomType ?? 'CLASSROOM') as Schemas['CreateRoom']['roomType'],
    capacity: String(room?.capacity ?? 40),
    isSharedSpace: room?.isSharedSpace ?? false,
    isActive: room?.isActive ?? true,
  });
  const capacity = /^\d{1,4}$/.test(form.capacity) ? Number(form.capacity) : null;
  const save = useMutation({
    mutationFn: () =>
      room
        ? call(() =>
            api.PATCH('/api/v1/rooms/{room_id}', {
              params: { path: { room_id: room.id } },
              body: {
                name: form.name.trim(),
                building: form.building.trim() || null,
                roomType: form.roomType,
                capacity: capacity ?? room.capacity,
                isSharedSpace: form.isSharedSpace,
                isActive: form.isActive,
              },
            }),
          )
        : call(() =>
            api.POST('/api/v1/rooms', {
              body: {
                code: form.code.trim(),
                name: form.name.trim(),
                building: form.building.trim() || null,
                roomType: form.roomType,
                capacity: capacity ?? 1,
                isSharedSpace: form.isSharedSpace,
              },
            }),
          ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['rooms'] });
      onDone();
    },
  });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <TextInput label="Code" required value={form.code} onChange={set('code')} disabled={room !== null} hint="As painted on the door: B12" />
        <TextInput label="Name" required value={form.name} onChange={set('name')} />
        <SelectInput label="Kind" value={form.roomType} onChange={set('roomType')}>
          {ROOM_TYPES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectInput>
        <TextInput
          label="Seats"
          required
          inputMode="numeric"
          value={form.capacity}
          onChange={set('capacity')}
          error={capacity === null || capacity < 1 ? 'A whole number of seats' : undefined}
        />
        <TextInput label="Building (optional)" value={form.building} onChange={set('building')} />
      </div>
      <Checkbox
        label="Shared space"
        hint="Several classes at once, such as a sports field: never double-booked."
        checked={form.isSharedSpace}
        onChange={(e) => setForm((f) => ({ ...f, isSharedSpace: e.target.checked }))}
      />
      {room && (
        <Checkbox
          label="In use"
          checked={form.isActive}
          onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
        />
      )}
      <ErrorNotice error={save.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={save.isPending} disabled={!form.code.trim() || form.name.trim().length < 2 || capacity === null || capacity < 1}>
          {room ? 'Save' : 'Add the room'}
        </Button>
      </div>
    </form>
  );
}
