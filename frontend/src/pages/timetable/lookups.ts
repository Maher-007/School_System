/**
 * What the timetable screens share: rooms, bell schedules, and how days
 * and times read.
 */

import { useQuery } from '@tanstack/react-query';
import { api, call } from '../../api/client';

export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const WEEKDAYS = [1, 2, 3, 4, 5];

export function dayName(day: number): string {
  return DAYS[day - 1] ?? `Day ${day}`;
}

/** "08:00:00" → "08:00". */
export function hhmm(time: string): string {
  return time.slice(0, 5);
}

export const ROOM_TYPES = [
  ['CLASSROOM', 'Classroom'],
  ['SCIENCE_LAB', 'Science lab'],
  ['ICT_LAB', 'ICT lab'],
  ['LIBRARY', 'Library'],
  ['WORKSHOP', 'Workshop'],
  ['LECTURE_HALL', 'Lecture hall'],
  ['AUDITORIUM', 'Auditorium'],
  ['SPORTS_FACILITY', 'Sports facility'],
  ['EXAM_HALL', 'Exam hall'],
  ['OTHER', 'Other'],
] as const;

export function roomTypeName(type: string | null | undefined): string {
  return ROOM_TYPES.find(([value]) => value === type)?.[1] ?? 'Any room';
}

export function useRooms(includeInactive = false) {
  return useQuery({
    queryKey: ['rooms', includeInactive],
    queryFn: () => call(() => api.GET('/api/v1/rooms', { params: { query: { includeInactive } } })),
  });
}

export function useBellSchedules(levelId?: string) {
  return useQuery({
    queryKey: ['bell-schedules', levelId ?? 'all'],
    queryFn: () => call(() => api.GET('/api/v1/bell-schedules', { params: { query: { levelId: levelId || undefined } } })),
  });
}

/** People or classes named more than once, once each, by name. */
export function unique(items: { id: string; name: string }[]): { id: string; name: string }[] {
  const seen = new Map<string, { id: string; name: string }>();
  for (const item of items) seen.set(item.id, item);
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Rows for a week grid: each distinct start and end, in order. */
export function bands<T extends { startTime: string; endTime: string }>(items: T[]): { startTime: string; endTime: string }[] {
  const seen = new Map<string, { startTime: string; endTime: string }>();
  for (const item of items) {
    const key = `${item.startTime}-${item.endTime}`;
    if (!seen.has(key)) seen.set(key, { startTime: item.startTime, endTime: item.endTime });
  }
  return [...seen.values()].sort((a, b) => a.startTime.localeCompare(b.startTime) || a.endTime.localeCompare(b.endTime));
}
