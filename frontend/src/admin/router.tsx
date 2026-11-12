/**
 * The admin dashboard: what superadmins and administrators (the bursar
 * among them) sign in to, at its own address, apart from the school's
 * website. Every page here is an administrator's.
 */

import type { RouteObject } from 'react-router';
import { ADMIN_ROLES } from '../auth/AuthProvider';
import { AcademicPage } from '../pages/admin/AcademicPage';
import { GradingScalesPage, UsersPage } from '../pages/admin/AccountsPages';
import { ClassDetailPage, ClassesPage } from '../pages/admin/ClassesPages';
import { GradeChangesPage } from '../pages/admin/GradeChangesPage';
import { MarkingSchemesPage } from '../pages/admin/MarkingSchemesPage';
import { BatchPage, ReportCardsPage } from '../pages/admin/ReportCardsAdminPages';
import { StudentDetailPage, StudentsPage } from '../pages/admin/StudentsPages';
import { SubjectPage, SubjectsPage } from '../pages/admin/SubjectsPages';
import { HolidaysPage } from '../pages/calendar/HolidaysPage';
import { AccountPage, ReceiptPage } from '../pages/fees/AccountPages';
import { ApprovalsPage } from '../pages/fees/ApprovalsPage';
import { BillingPage, FeesPage } from '../pages/fees/BillsPages';
import { DiscountsPage } from '../pages/fees/DiscountsPage';
import { PlansPage } from '../pages/fees/PlansPage';
import { PriceListPage } from '../pages/fees/PriceListPage';
import { FinanceReportsPage } from '../pages/fees/ReportsPage';
import { AdminReportCardPage } from '../pages/ReportCardPages';
import { BellSchedulesPage } from '../pages/timetable/BellSchedulesPage';
import { TimetableRunPage } from '../pages/timetable/GeneratePages';
import { RoomsPage } from '../pages/timetable/RoomsPage';
import { TimetablePage } from '../pages/timetable/TimetablePage';
import { app, only, staff } from '../routing';

export const adminRoutes: RouteObject[] = app([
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
]);
