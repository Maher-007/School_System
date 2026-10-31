import type { ReactNode } from 'react';
import { Link, type RouteObject } from 'react-router';
import { ADMIN_ROLES, type BaseRole } from './auth/AuthProvider';
import { PermissionGate, RequireAuth, RoleGate } from './auth/guards';
import { EmptyState } from './components/ui';
import { AppShell } from './layout/AppShell';
import { AcademicPage } from './pages/admin/AcademicPage';
import { GradingScalesPage, UsersPage } from './pages/admin/AccountsPages';
import { ClassDetailPage, ClassesPage } from './pages/admin/ClassesPages';
import { GradeChangesPage } from './pages/admin/GradeChangesPage';
import { MarkingSchemesPage } from './pages/admin/MarkingSchemesPage';
import { SubjectPage, SubjectsPage } from './pages/admin/SubjectsPages';
import { BatchPage, ReportCardsPage } from './pages/admin/ReportCardsAdminPages';
import { StudentDetailPage, StudentsPage } from './pages/admin/StudentsPages';
import { CalendarPage } from './pages/calendar/CalendarPage';
import { HolidaysPage } from './pages/calendar/HolidaysPage';
import { AccountPage, ReceiptPage } from './pages/fees/AccountPages';
import { ApprovalsPage } from './pages/fees/ApprovalsPage';
import { BillingPage, FeesPage } from './pages/fees/BillsPages';
import { DiscountsPage } from './pages/fees/DiscountsPage';
import { ChildFeesPage, MyFeesPage } from './pages/fees/FamilyFeesPages';
import { PaymentResultPage } from './pages/fees/PayOnlinePages';
import { PlansPage } from './pages/fees/PlansPage';
import { PriceListPage } from './pages/fees/PriceListPage';
import { FinanceReportsPage } from './pages/fees/ReportsPage';
import { HomePage } from './pages/HomePage';
import { AvailabilityPage } from './pages/timetable/AvailabilityPage';
import { BellSchedulesPage } from './pages/timetable/BellSchedulesPage';
import { TimetableRunPage } from './pages/timetable/GeneratePages';
import { ChildTimetablePage, MyTimetablePage } from './pages/timetable/OwnTimetablePages';
import { RoomsPage } from './pages/timetable/RoomsPage';
import { TimetablePage } from './pages/timetable/TimetablePage';
import { SecurityPage } from './pages/SecurityPage';
import {
  AdminReportCardPage,
  ChildReportCardPage,
  ChildReportCardsPage,
  MyReportCardPage,
  MyReportCardsPage,
} from './pages/ReportCardPages';
import { SignInPage } from './pages/SignInPage';
import { LessonsPage } from './pages/teacher/LessonsPage';
import { MarksGridPage, MarksIndexPage } from './pages/teacher/MarksPages';
import { RegisterPage } from './pages/teacher/RegisterPage';

function only(roles: BaseRole[], page: ReactNode) {
  return <RoleGate roles={roles}>{page}</RoleGate>;
}

/** A staff page that one permission opens. */
function staff(code: string | string[], page: ReactNode) {
  return only(ADMIN_ROLES, <PermissionGate code={code}>{page}</PermissionGate>);
}

function NotFoundPage() {
  return (
    <EmptyState title="There is nothing at this address">
      <Link to="/" className="font-semibold text-brand-700 underline">
        Go to the home page
      </Link>
    </EmptyState>
  );
}

export const routes: RouteObject[] = [
  { path: '/sign-in', element: <SignInPage /> },
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    children: [
      { index: true, element: <HomePage /> },
      { path: 'security', element: <SecurityPage /> },
      { path: 'calendar', element: <PermissionGate code="calendar.read"><CalendarPage /></PermissionGate> },
      { path: 'calendar/holidays', element: staff('holidays.manage', <HolidaysPage />) },

      { path: 'students', element: only(ADMIN_ROLES, <StudentsPage />) },
      { path: 'students/:studentId', element: only(ADMIN_ROLES, <StudentDetailPage />) },
      { path: 'classes', element: only(ADMIN_ROLES, <ClassesPage />) },
      { path: 'classes/:classGroupId', element: only(ADMIN_ROLES, <ClassDetailPage />) },
      { path: 'subjects', element: only(ADMIN_ROLES, <SubjectsPage />) },
      { path: 'subjects/:offeringId', element: only(ADMIN_ROLES, <SubjectPage />) },
      { path: 'marking-schemes', element: only(ADMIN_ROLES, <MarkingSchemesPage />) },
      { path: 'grade-changes', element: only(ADMIN_ROLES, <GradeChangesPage />) },
      { path: 'academic', element: only(ADMIN_ROLES, <AcademicPage />) },
      { path: 'report-cards', element: only(ADMIN_ROLES, <ReportCardsPage />) },
      { path: 'report-cards/batches/:batchId', element: only(ADMIN_ROLES, <BatchPage />) },
      { path: 'report-cards/cards/:cardId', element: only(ADMIN_ROLES, <AdminReportCardPage />) },
      { path: 'users', element: only(ADMIN_ROLES, <UsersPage />) },
      { path: 'grading-scales', element: only(['SUPERADMIN'], <GradingScalesPage />) },

      { path: 'timetable', element: staff('timetable.read', <TimetablePage />) },
      { path: 'timetable/runs/:runId', element: staff('timetable.generate', <TimetableRunPage />) },
      { path: 'bell-schedules', element: staff('timetable.read', <BellSchedulesPage />) },
      { path: 'rooms', element: staff('rooms.manage', <RoomsPage />) },

      { path: 'fees', element: staff('fees.read', <FeesPage />) },
      { path: 'fees/billing', element: staff('invoices.issue', <BillingPage />) },
      { path: 'fees/price-list', element: staff('fee_items.manage', <PriceListPage />) },
      { path: 'fees/reports', element: staff('finance.reports.read', <FinanceReportsPage />) },
      { path: 'fees/discounts', element: staff('discounts.manage', <DiscountsPage />) },
      { path: 'fees/plans', element: staff('invoices.issue', <PlansPage />) },
      { path: 'fees/approvals', element: staff(['refunds.approve', 'adjustments.approve'], <ApprovalsPage />) },
      { path: 'fees/pupils/:studentId', element: staff('fees.read', <AccountPage />) },
      { path: 'fees/pupils/:studentId/receipts/:paymentId', element: staff('fees.read', <ReceiptPage />) },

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

      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
