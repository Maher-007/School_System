/**
 * Starts an app: the school's website (main.tsx) or the admin dashboard
 * (admin/main.tsx). Each says which it is first, so that signing in,
 * renewing and signing out go to its own session.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider, type RouteObject } from 'react-router';
import { ApiError } from './api/errors';
import { AuthProvider } from './auth/AuthProvider';
import './index.css';
import { setPortal, type Portal } from './portal';

export function boot(portal: Portal, routes: RouteObject[]): void {
  setPortal(portal);

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // Retry what might succeed on a second try (a dropped connection, a
        // server restarting). An answer the API gave on purpose — not found,
        // not allowed, not valid — will not change, so it is not retried.
        retry: (failures, error) =>
          failures < 2 && (!(error instanceof ApiError) || error.status === 0 || error.status >= 500),
        staleTime: 30_000,
        refetchOnWindowFocus: false,
      },
    },
  });

  const router = createBrowserRouter(routes);

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
