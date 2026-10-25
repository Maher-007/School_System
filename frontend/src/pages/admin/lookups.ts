/**
 * The lists the setup screens choose from. Each is one shared query, so
 * every page that shows the levels (or the teachers) agrees on them, and a
 * change made on one page refreshes the others.
 */

import { useQuery } from '@tanstack/react-query';
import { api, call, type Schemas } from '../../api/client';

export function useLevels() {
  return useQuery({ queryKey: ['levels'], queryFn: () => call(() => api.GET('/api/v1/levels')) });
}

export function useYears() {
  return useQuery({ queryKey: ['academic-years'], queryFn: () => call(() => api.GET('/api/v1/academic-years')) });
}

/** The current year if one is set, otherwise the latest. */
export function defaultYear(years: Schemas['AcademicYearOut'][] | undefined) {
  return years?.find((y) => y.isCurrent) ?? years?.[0];
}

export function usePeriods(yearId: string) {
  return useQuery({
    queryKey: ['academic-periods', yearId],
    queryFn: () => call(() => api.GET('/api/v1/academic-periods', { params: { query: { academicYearId: yearId } } })),
    enabled: Boolean(yearId),
  });
}

/** Every term of every year, for naming the one a subject belongs to. */
export function useAllPeriods() {
  return useQuery({
    queryKey: ['academic-periods', 'all'],
    queryFn: () => call(() => api.GET('/api/v1/academic-periods')),
  });
}

export function useYearGroups() {
  return useQuery({ queryKey: ['year-groups'], queryFn: () => call(() => api.GET('/api/v1/year-groups')) });
}

export function useClasses(yearId: string | undefined) {
  return useQuery({
    queryKey: ['class-groups', yearId],
    queryFn: () => call(() => api.GET('/api/v1/class-groups', { params: { query: { academicYearId: yearId } } })),
    enabled: Boolean(yearId),
  });
}

export function useCourses(levelId?: string) {
  return useQuery({
    queryKey: ['courses', levelId ?? 'all'],
    queryFn: () => call(() => api.GET('/api/v1/courses', { params: { query: { levelId: levelId || undefined } } })),
  });
}

/** Staff who can be given a class or a subject today. */
export function useActiveStaff() {
  return useQuery({
    queryKey: ['staff', 'active'],
    queryFn: () => call(() => api.GET('/api/v1/staff', { params: { query: { employmentStatus: 'ACTIVE' } } })),
  });
}

export function staffLabel(member: Schemas['StaffMemberOut']): string {
  return `${member.firstName} ${member.lastName} · ${member.jobTitle}`;
}
