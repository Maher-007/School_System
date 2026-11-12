/**
 * The school's website: what teachers, parents and pupils sign in to. The
 * administrators' pages are the admin dashboard's (admin/router.tsx), a
 * separate app at its own address, and none of them is bundled here.
 */

import type { RouteObject } from 'react-router';
import { ChildFeesPage, MyFeesPage } from './pages/fees/FamilyFeesPages';
import { PaymentResultPage } from './pages/fees/PayOnlinePages';
import { ChildReportCardPage, ChildReportCardsPage, MyReportCardPage, MyReportCardsPage } from './pages/ReportCardPages';
import { LessonsPage } from './pages/teacher/LessonsPage';
import { MarksGridPage, MarksIndexPage } from './pages/teacher/MarksPages';
import { RegisterPage } from './pages/teacher/RegisterPage';
import { AvailabilityPage } from './pages/timetable/AvailabilityPage';
import { ChildTimetablePage, MyTimetablePage } from './pages/timetable/OwnTimetablePages';
import { app, only } from './routing';

export const routes: RouteObject[] = app([
  { path: 'lessons', element: only(['TEACHER'], <LessonsPage />) },
  { path: 'lessons/:sessionId', element: only(['TEACHER'], <RegisterPage />) },
  { path: 'marks', element: only(['TEACHER'], <MarksIndexPage />) },
  { path: 'marks/:offeringId', element: only(['TEACHER'], <MarksGridPage />) },
  { path: 'my-timetable', element: only(['TEACHER', 'STUDENT'], <MyTimetablePage />) },
  { path: 'my-availability', element: only(['TEACHER'], <AvailabilityPage />) },

  { path: 'children/:childRef', element: only(['PARENT'], <ChildReportCardsPage />) },
  { path: 'children/report-cards/:cardRef', element: only(['PARENT'], <ChildReportCardPage />) },
  { path: 'children/:childRef/fees', element: only(['PARENT'], <ChildFeesPage />) },
  { path: 'children/:childRef/timetable', element: only(['PARENT'], <ChildTimetablePage />) },
  { path: 'payments/result', element: only(['PARENT'], <PaymentResultPage />) },

  { path: 'my-report-cards', element: only(['STUDENT'], <MyReportCardsPage />) },
  { path: 'my-report-cards/:cardRef', element: only(['STUDENT'], <MyReportCardPage />) },
  { path: 'my-fees', element: only(['STUDENT'], <MyFeesPage />) },
]);
