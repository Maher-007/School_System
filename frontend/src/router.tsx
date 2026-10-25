import type { ReactNode } from 'react';
import { Link, type RouteObject } from 'react-router';
import { ADMIN_ROLES, type BaseRole } from './auth/AuthProvider';
import { RequireAuth, RoleGate } from './auth/guards';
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
import { HomePage } from './pages/HomePage';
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

      { path: 'lessons', element: only(['TEACHER'], <LessonsPage />) },
      { path: 'lessons/:sessionId', element: only(['TEACHER'], <RegisterPage />) },
      { path: 'marks', element: only(['TEACHER'], <MarksIndexPage />) },
      { path: 'marks/:offeringId', element: only(['TEACHER'], <MarksGridPage />) },

      { path: 'children/:childRef', element: only(['PARENT'], <ChildReportCardsPage />) },
      { path: 'children/report-cards/:cardRef', element: only(['PARENT'], <ChildReportCardPage />) },

      { path: 'my-report-cards', element: only(['STUDENT'], <MyReportCardsPage />) },
      { path: 'my-report-cards/:cardRef', element: only(['STUDENT'], <MyReportCardPage />) },

      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
