import { useState, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { type BaseRole, type Me, useAuth, useCan, useMe, useRole } from '../auth/AuthProvider';
import { Button, EmptyState } from '../components/ui';
import { APP_NAME } from '../config';
import { formatDate, humanise } from '../lib/format';
import { portal } from '../portal';

interface NavItem {
  to: string;
  label: string;
  /** Offered only to a role holding this permission. */
  permission?: string;
}

/** What each role is offered. The API enforces the same lines regardless. */
const NAV: Record<BaseRole, NavItem[]> = {
  SUPERADMIN: [
    { to: '/', label: 'Home' },
    { to: '/students', label: 'Pupils' },
    { to: '/classes', label: 'Classes' },
    { to: '/subjects', label: 'Subjects' },
    { to: '/academic', label: 'Years and terms' },
    { to: '/calendar', label: 'Calendar', permission: 'calendar.read' },
    { to: '/timetable', label: 'Timetable', permission: 'timetable.read' },
    { to: '/report-cards', label: 'Report cards' },
    { to: '/fees', label: 'Fees', permission: 'fees.read' },
    { to: '/grade-changes', label: 'Grade changes' },
    { to: '/marking-schemes', label: 'Marking schemes' },
    { to: '/grading-scales', label: 'Grading scales' },
    { to: '/users', label: 'Accounts' },
  ],
  ADMIN: [
    { to: '/', label: 'Home' },
    { to: '/students', label: 'Pupils' },
    { to: '/classes', label: 'Classes' },
    { to: '/subjects', label: 'Subjects' },
    { to: '/academic', label: 'Years and terms' },
    { to: '/calendar', label: 'Calendar', permission: 'calendar.read' },
    { to: '/timetable', label: 'Timetable', permission: 'timetable.read' },
    { to: '/report-cards', label: 'Report cards' },
    { to: '/fees', label: 'Fees', permission: 'fees.read' },
    { to: '/grade-changes', label: 'Grade changes' },
    { to: '/marking-schemes', label: 'Marking schemes' },
    { to: '/users', label: 'Accounts' },
  ],
  TEACHER: [
    { to: '/', label: 'Home' },
    { to: '/my-timetable', label: 'Timetable', permission: 'timetable.read' },
    { to: '/lessons', label: 'Registers' },
    { to: '/calendar', label: 'Calendar', permission: 'calendar.read' },
    { to: '/marks', label: 'Marks' },
  ],
  PARENT: [
    { to: '/', label: 'My children' },
    { to: '/calendar', label: 'Calendar', permission: 'calendar.read' },
  ],
  STUDENT: [
    { to: '/', label: 'Home' },
    { to: '/my-timetable', label: 'Timetable', permission: 'timetable.read' },
    { to: '/my-report-cards', label: 'Report cards' },
    { to: '/my-fees', label: 'Fees', permission: 'fees.read' },
    { to: '/calendar', label: 'Calendar', permission: 'calendar.read' },
  ],
};

export function AppShell() {
  const me = useMe();
  const role = useRole();
  const can = useCan();
  const { signOut } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const location = useLocation();
  const items = (NAV[role] ?? NAV.STUDENT).filter((item) => !item.permission || can(item.permission));

  return (
    <div className="min-h-screen md:flex">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      <aside className="no-print bg-brand-800 text-white md:sticky md:top-0 md:flex md:h-screen md:w-60 md:flex-col">
        <div className="flex items-center justify-between px-4 py-3 md:py-5">
          <span className="text-sm font-semibold tracking-wide">
            {APP_NAME}
            {portal() === 'ADMIN' && <span className="block text-xs font-normal text-brand-100">Admin dashboard</span>}
          </span>
          <button
            type="button"
            className="rounded p-2 text-sm md:hidden"
            aria-expanded={menuOpen}
            aria-controls="main-nav"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? 'Close' : 'Menu'}
          </button>
        </div>
        <nav
          id="main-nav"
          aria-label="Main"
          className={`${menuOpen ? 'block' : 'hidden'} space-y-1 px-2 pb-4 md:block md:flex-1`}
        >
          {items.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              onClick={() => setMenuOpen(false)}
              className={({ isActive }) =>
                `block rounded-md px-3 py-2 text-sm font-medium ${
                  isActive ? 'bg-white/15 text-white' : 'text-emerald-50/90 hover:bg-white/10'
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className={`${menuOpen ? 'block' : 'hidden'} border-t border-white/15 px-4 py-4 md:block`}>
          <p className="truncate text-sm font-medium">
            {me.firstName} {me.lastName}
          </p>
          <p className="text-xs text-emerald-100/80">{humanise(role)}</p>
          <NavLink
            to="/security"
            onClick={() => setMenuOpen(false)}
            className={({ isActive }) =>
              `mt-3 block rounded-md px-3 py-1.5 text-sm font-medium ${
                isActive ? 'bg-white/15 text-white' : 'text-emerald-50/90 hover:bg-white/10'
              }`
            }
          >
            Security
          </NavLink>
          <Button
            variant="secondary"
            className="mt-3 w-full"
            busy={signingOut}
            onClick={async () => {
              setSigningOut(true);
              await signOut();
            }}
          >
            Sign out
          </Button>
          <button
            type="button"
            className="mt-2 w-full rounded px-2 py-1 text-xs text-emerald-50/90 underline-offset-2 hover:underline disabled:opacity-60"
            disabled={signingOut}
            onClick={async () => {
              setSigningOut(true);
              await signOut({ everywhere: true });
            }}
          >
            Sign out on all devices
          </button>
        </div>
      </aside>

      <main id="main" className="min-w-0 flex-1 px-4 py-6 md:px-8 md:py-8" key={location.pathname}>
        <div className="mx-auto max-w-6xl">
          <TwoFactorGate me={me} onSecurityPage={location.pathname === '/security'}>
            <Outlet />
          </TwoFactorGate>
        </div>
      </main>
    </div>
  );
}

/**
 * A role that needs two-factor sign-in: a reminder while there is time, and
 * once the time is up, only Security settings. The API refuses the rest
 * anyway; this says why instead of showing a page of errors.
 */
function TwoFactorGate({ me, onSecurityPage, children }: { me: Me; onSecurityPage: boolean; children: ReactNode }) {
  if (!me.mfaRequired || me.mfaEnabled) return <>{children}</>;
  const until = me.mfaGraceUntil ? new Date(me.mfaGraceUntil) : null;
  const overdue = until !== null && until.getTime() <= Date.now();

  if (overdue && !onSecurityPage) {
    return (
      <EmptyState title="Set up two-factor sign-in to carry on">
        <p>Your role needs it, and the time to set it up has passed.</p>
        <Link to="/security" className="mt-3 inline-block font-semibold text-brand-700 underline">
          Set it up now
        </Link>
      </EmptyState>
    );
  }
  return (
    <>
      {!onSecurityPage && (
        <div role="status" className="no-print mb-6 rounded-md bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
          Your role needs two-factor sign-in{until ? `: set it up by ${formatDate(until.toISOString())}` : ''}.{' '}
          <Link to="/security" className="font-semibold underline">
            Set it up
          </Link>
        </div>
      )}
      {children}
    </>
  );
}
