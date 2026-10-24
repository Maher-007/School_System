# Frontend

React + Vite + TypeScript, talking to the FastAPI backend in `../api`.

```
npm install
npm run dev          http://localhost:5190 (needs the API running: ..\scripts\start-backend.cmd)
npm test             unit and component tests (Vitest), no server needed
npm run e2e          the real app in a real browser (Playwright), see below
npm run build        production build into dist/
npm run gen:api      regenerate src/api/schema.d.ts after any API change
```

Port 5190 rather than Vite's usual 5173: another project on this machine serves 5173, and
the browser would reach it instead. The API's `CORS_ORIGINS` names 5190 to match.

## How it talks to the API

- **Typed end to end.** `src/api/schema.d.ts` is generated from the API's OpenAPI document,
  so every path, parameter and response field is checked by the compiler. Change an endpoint,
  run `npm run gen:api`, and `npm run typecheck` shows every screen the change affects.
- **One origin.** In development Vite forwards `/api` to the API on 3001, so the app and the
  API share an origin, exactly as they will behind one domain in production.
- **The access token lives in memory only**, never in localStorage, so script injected into
  the page cannot take it. The session is restored on load from the refresh cookie, which is
  HttpOnly and sent only to `/api/v1/auth`.
- **Renewal is one at a time.** The API treats a refresh token used twice as stolen, so
  requests failing together share a single refresh (`src/api/session.ts`).
- **Errors are shown as the API words them**, with the reference support can look up.

## Where things are

```
src/api/        the client, the session, the error type, the generated types
src/auth/       who is signed in; route guards (what the app OFFERS — the API enforces)
src/components/ the shared building blocks; the report card
src/pages/      one file per screen or group of screens, by role
e2e/            Playwright journeys
```

## End-to-end tests

They write to the database (a lesson, a register), so run them against the LOCAL one:

```
..\scripts\start-backend-local.cmd
npm run e2e
```

Afterwards, `..\scripts\start-backend.cmd` puts the API back on Supabase.
