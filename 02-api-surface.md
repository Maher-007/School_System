# School Management System — Phase 0.2: API Surface

| | |
|---|---|
| **Status** | DRAFT — awaiting your approval. No application code has been written. |
| **Version** | 0.1 · 19 September 2026 |
| **Scope** | Every endpoint, the permission and access condition guarding it, request/response shapes, real-time events, inbound webhooks, and the background-job surface. Built on the approved Phase 0.1 schema (`01-database-schema.md`). |
| **Decided since Phase 0.1** | D1 **NestJS**, D2 **Prisma**, D3 **Paystack**, D5 **limited RLS**. D4 (SMS provider) and D6 (chatbot retrieval) remain open and block nothing here. |
| **Next step after approval** | Phase 0.3 — module build order and the monorepo scaffold (Postgres + Redis + API + web under `docker-compose`). |

## How to review this document

1. Read **§3 (conventions)** and **§4 (the hard parts)** first. Those set the rules every endpoint below obeys — the error envelope, pagination, idempotency, and above all the **authorization contract in §4.2**, which is where a mistake becomes a data breach rather than a bug.
2. Skim the module catalogues (**§5–§24**). Each is a table of `METHOD PATH → permission · access condition`. Look for anything your institution does differently, and for any endpoint you expected that is missing.
3. Answer the **open decisions in §29 (E1–E7)**. Reply by number, e.g. "E3: 15 minutes".
4. Requirement traceability is in **§28**, so you can check each brief section landed somewhere.

---

## 1. Summary

- **One REST API** under `/api/v1`, plus a `/public` read surface for the website, a `/webhooks` surface for gateways, and one Socket.IO namespace for real-time. **422 endpoints** across the 20 module catalogues (§5–§24), plus 23 on the public and webhook surfaces.
- **Every endpoint declares a permission code and an access condition** in code (`@RequirePermission('marks.enter', 'ASSIGNED')`). The condition is not advisory: it selects the `AccessScope` that the repository layer *requires* as an argument. There is no unscoped read path for a sensitive model (§4.2).
- **Parents and students have their own controllers**, which query only the frozen published tables. A parent request cannot reach `marks` or `course_results` because no route on their surface maps to those repositories (§4.3).
- **Errors are RFC 9457 `application/problem+json`** with a machine-readable `code` and a `detail` written in plain language for the person reading it, per brief §11A. No stack traces, no raw constraint names (§3.3).
- **Scheduling writes are pre-checked and return a plain-language conflict list** on 409 ("Mr Mensah is already teaching SHS 2A at this time"), with the database exclusion constraints from schema §3.4 as the backstop (§4.4).
- **Payments are never completed by the browser.** `POST /payments/initiate` returns a hosted-checkout URL; only a signature-verified Paystack webhook or our own verify call moves money. The webhook route reads the **raw** body and is excluded from the global JSON parser (§4.6).
- **Long-running work returns `202` with a `jobRunId`**, never a held-open request: timetable generation, exam scheduling, bulk report publishing, broadcasts, exports (§4.5).
- **Rate limits, idempotency keys and audit writes are specified per endpoint**, not left to implementation taste (§3.6, §3.8, §3.9).

## 2. Decisions carried in from Phase 0.1

| # | Decision | Effect on this document |
|---|---|---|
| **D1** | **NestJS** | Guards, pipes and interceptors are the enforcement points. Each schema module (§4–§23) becomes one Nest module with the same name. |
| **D2** | **Prisma** | DTOs are hand-written Zod schemas; Prisma types are internal and never serialised straight to a response. |
| **D3** | **Paystack** | One payment provider adapter behind `PaymentGatewayPort`. Webhook signature is HMAC-SHA512 of the raw body in `x-paystack-signature` (§4.6). |
| **D5** | **Limited RLS** | Every request whose active role is `PARENT` or `STUDENT` runs inside a transaction that sets `app.user_id`. The table list and the transaction contract are in §4.2.4. |
| **D4** | *open* — SMS provider | Endpoints reference `integration_providers` by `kind = 'SMS'`. Nothing in §18 changes when you pick one. |
| **D6** | *open* — chatbot retrieval | `POST /chat/messages` is unchanged either way; only the retrieval implementation behind it differs (§24). |

---

## 3. Conventions

### 3.1 Base paths and versioning

| Surface | Base | Auth | Notes |
|---|---|---|---|
| Application API | `/api/v1` | Bearer access token | Everything an authenticated user does |
| Public site API | `/public/v1` | none | Read-only CMS, calendar, gallery, plus three write endpoints (application, enquiry, newsletter) — all rate-limited and captcha-gated |
| Webhooks | `/webhooks/:provider` | provider signature | No session, no CSRF, raw body |
| Real-time | `/rt` (Socket.IO) | access token on handshake | §25 |
| Health | `/healthz`, `/readyz` | none | Liveness and readiness for the container platform |

Version lives in the path. A breaking change to any response shape means `/api/v2`; additive fields do not. Deprecated endpoints return a `Deprecation` and `Sunset` header for one minor cycle before removal.

### 3.2 Request and response envelope

**Single resource** — the object, unwrapped:

```json
{ "id": "stu_7f3a…", "firstName": "Ama", "admissionNumber": "2026/0451" }
```

**Collection** — data plus a page object, always, even when short:

```json
{
  "data": [ … ],
  "page": { "nextCursor": "eyJrIjoi…", "hasMore": true, "limit": 50 }
}
```

**Identifiers.** Internal UUIDs are never exposed to `PARENT`, `STUDENT` or the chatbot (schema §2.1). Those surfaces receive **opaque references** — a prefixed, HMAC-signed short id (`stu_7f3a…`, `inv_91c2…`) that the API resolves back to a UUID and validates against the caller's scope in the same step. Staff surfaces use raw UUIDs, since staff already hold scoped access to the records. *Built (E1): `stu_…` for pupils, `rpc_…` for report cards and `inv_…` for bills — the UUID through AES-256 as one block, with a key per kind, plus a 6-byte HMAC tag, keys derived from `OPAQUE_REF_SECRET` (`api/app/common/refs.py`). A forged, altered or wrong-kind reference is answered NOT_FOUND, like a record that is not theirs. A caller's own account, sessions and sign-in methods keep their ids: they name nothing but the caller.*

**Casing.** JSON is `camelCase`; the database is `snake_case`; the mapping happens in the DTO layer, never by string transform on arbitrary objects.

**Money** is always an integer minor unit plus a currency, never a float and never a formatted string:

```json
{ "amountMinor": 185000, "currency": "GHS" }
```

**Instants** are RFC 3339 UTC (`2026-09-19T08:30:00Z`). **Calendar days** are `YYYY-MM-DD` with no timezone — a due date is a date, not an instant. **Times of day** are `HH:MM` interpreted in `Africa/Accra` (schema §2.1). **Phones** are E.164 strings.

### 3.3 Errors

`application/problem+json`, RFC 9457:

```json
{
  "type": "https://api.school.edu.gh/problems/conflict",
  "title": "Timetable conflict",
  "status": 409,
  "detail": "Mr Mensah is already teaching SHS 2A Mathematics at this time on Tuesday.",
  "instance": "/api/v1/timetables/3f1…/entries/9ab…",
  "code": "TIMETABLE_CONFLICT",
  "requestId": "01J8…",
  "conflicts": [ … ]
}
```

- `detail` is **written for the person reading it** and is safe to show verbatim in the UI (brief §11A). It never contains a SQL constraint name, a stack frame, an internal id, or another person's data.
- `code` is the stable machine-readable string the frontend branches on. `title` is a short heading. `requestId` correlates with structured logs and the audit trail.
- Validation failures add `errors: [{ path, code, message }]` so a form can highlight fields.

| Status | `code` examples | When |
|---|---|---|
| 400 | `VALIDATION_FAILED`, `MALFORMED_CURSOR` | Zod rejected the body, query or params |
| 401 | `NOT_AUTHENTICATED`, `TOKEN_EXPIRED`, `SESSION_REVOKED` | Missing, expired or revoked credentials |
| 403 | `PERMISSION_DENIED`, `OUT_OF_SCOPE`, `STEP_UP_REQUIRED`, `MFA_ENROLMENT_REQUIRED`, `ACCOUNT_UNVERIFIED` | Authenticated but not entitled. **A row the caller may not see returns 404, not 403** (§4.2.3) |
| 404 | `NOT_FOUND` | Absent, or outside the caller's entitlement — deliberately indistinguishable |
| 409 | `VERSION_CONFLICT`, `TIMETABLE_CONFLICT`, `EXAM_CONFLICT`, `SLOT_TAKEN`, `DUPLICATE_RESOURCE`, `STATE_INVALID` | Optimistic-concurrency loss, scheduling clash, or an illegal state transition (publishing an already-published batch) |
| 410 | `GONE` | An expired OTP, appointment hold, invitation or download link |
| 413 | `FILE_TOO_LARGE` | Above the per-purpose cap |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Magic-byte check failed, whatever the extension claimed |
| 422 | `IDEMPOTENCY_KEY_REUSED`, `UNPROCESSABLE` | Same idempotency key, different body; or semantically impossible input |
| 423 | `ACCOUNT_LOCKED` | Lockout back-off is in force |
| 429 | `RATE_LIMITED` | With `Retry-After` |
| 500/503 | `INTERNAL_ERROR`, `DEPENDENCY_UNAVAILABLE` | Generic text only; details go to logs |

### 3.4 Pagination

**Keyset (default)** for anything that grows without bound — attendance history, messages, notifications, ledger entries, audit logs, media, applications:

`GET /…?limit=50&cursor=<opaque>` → `page: { nextCursor, hasMore, limit }`

The cursor encodes the sort key and the tie-breaking `id` (schema §28), is HMAC-signed, and is rejected with `MALFORMED_CURSOR` if tampered with or if the sort changed. `limit` defaults to 50, caps at 200 (1000 for exports, which stream).

**Offset** only for small bounded admin lists (roles, fee items, rooms, levels, calendar event types): `?page=1&perPage=25` → `page: { page, perPage, total, totalPages }`.

Every list endpoint below is paginated. The catalogue marks offset lists with **(o)**; everything else is keyset.

### 3.5 Filtering, sorting, sparse responses

- Filters are explicit named query parameters (`?academicPeriodId=`, `?status=PUBLISHED`, `?from=&to=`), never a generic query language — an open filter grammar is an access-control hole.
- `?sort=` accepts only an allow-list per endpoint, and each allowed value is backed by an index (schema §28). An unlisted value is a 400.
- `?include=` accepts a small allow-list of relations per endpoint, to avoid N+1 round trips from the dashboards without inventing GraphQL.

### 3.6 Idempotency

`Idempotency-Key` (a client-generated UUID) is **required** on:

| Endpoint | Why |
|---|---|
| `POST /payments/initiate` | A double-tap must not create two transactions |
| `POST /payments/offline` | The same bank slip must not be recorded twice |
| `POST /broadcasts/:id/send` | Re-sending an SMS blast costs real money |
| `POST /report-batches/:id/publish` | Publishing twice would reissue every card |
| `POST /timetable-runs/:id/apply`, `POST /exam-runs/:id/apply` | Applying twice would duplicate placements |
| `POST /refunds`, `POST /adjustments` | Financial writes |

Backed by `idempotency_keys` (PK `user_id, endpoint, key`). A replay with the same `request_hash` returns the **stored original response** with `Idempotent-Replay: true`. A replay with a *different* body is `422 IDEMPOTENCY_KEY_REUSED`. Keys expire after 48 hours.

### 3.7 Validation

Every route validates `params`, `query` and `body` with Zod before the handler runs — a global `ZodValidationPipe`, with no route opting out. Unknown keys are stripped, not ignored. Shared DTO schemas live in `packages/shared` and are imported by both the API and the web client, so the two cannot drift.

### 3.8 Rate limits

Applied per user where authenticated and per IP otherwise, on a Redis token bucket. Limits are `settings` keys, not constants.

| Bucket | Limit | Applies to |
|---|---|---|
| `auth.login` | 5 / 15 min per identifier + 20 / 15 min per IP | `POST /auth/login` (on top of the account lockout back-off) |
| `auth.otp.request` | 3 / 10 min per destination, 30 s cooldown | OTP send and resend |
| `auth.otp.verify` | 5 attempts per code (then the code dies) | OTP confirm |
| `auth.password.forgot` | 3 / hour per identifier | Always answers 202 regardless |
| `link.redeem` | 5 / hour per user, 20 / day per IP | Guardian link-code redemption |
| `payments.initiate` | 10 / hour per user, 3 / minute | Plus `payment_risk_flags` velocity rules |
| `chat.messages` | 30 / hour visitor, 120 / hour authenticated | Controls both abuse and model cost |
| `public.forms` | 5 / hour per IP | Application, enquiry, newsletter |
| `files.upload` | 60 / hour per user | |
| `read.general` | 300 / minute per user | |
| `write.general` | 60 / minute per user | |

### 3.9 Audit

Endpoints marked **⊕** in the catalogues write an `audit.audit_logs` row (schema §3.3) inside the same transaction as the change. The interceptor captures actor, session, request id, IP, target, and redacted before/after. Denied requests on sensitive resources are written with `outcome = 'DENIED'`, which is what feeds the privilege-escalation alert — **a 403 is a security event, not just a response**.

Endpoints marked **†** additionally require a fresh step-up 2FA challenge (§4.1.4); **‡** marks financial endpoints, whose holders must have 2FA enrolled. These markers match Appendix B of the schema.

### 3.10 Files

- **Upload** is two-step: `POST /files` (multipart, one file) validates magic bytes against the per-purpose allow-list, caps size, strips EXIF, stores outside the web root with a random object key, and returns `{ fileId, scanStatus }`. The file is **not servable until `scanStatus` is `CLEAN`**. The owning resource is then created or updated with that `fileId`.
- **Download** is always `GET /files/:id`, which authorizes through the *owning entity* (schema §22) and 302s to a short-lived signed URL. There is no public bucket path for private files.
- Generated PDFs (reports, transcripts, receipts, timetables) are `files` rows too, fetched the same way.

### 3.11 Headers

Request: `Authorization: Bearer …`, `Idempotency-Key`, `X-Request-Id` (echoed, generated if absent), `X-Active-Role` (optional; selects which role assignment a multi-role user is acting under, defaulting to the session's `active_role_assignment_id`).

Response: `X-Request-Id`, `RateLimit-*`, `Deprecation`/`Sunset` where relevant. Security headers (CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`) are set globally by Helmet.

---

## 4. The hard parts

### 4.1 Authentication

*As built: two apps sign in here, the school's website (teachers, parents, pupils) and the admin dashboard (superadmins and administrators), each at its own address. `POST /auth/login` and `/auth/login/mfa` take `portal: SCHOOL | ADMIN`; once the password is known to be right, an account that belongs on the other app is refused with `403 WRONG_PORTAL` (`portal` names where it belongs), before any code is asked for. Each app keeps its own refresh cookie (`sms_refresh`, `sms_refresh_admin`): `POST /auth/refresh`, `/auth/logout` and `/auth/logout-all` take `?portal=`. A client naming no portal is not checked and uses `sms_refresh`.*

#### 4.1.1 Tokens

| Token | Lifetime | Carried in | Contents |
|---|---|---|---|
| Access | 10 min | `Authorization: Bearer` | `sub`, `sessionId`, `tokenVersion`, `activeRoleAssignmentId`, `baseRole` |
| Refresh | 30 days, rotating | `HttpOnly; Secure; SameSite=Strict` cookie scoped to `/api/v1/auth/refresh` | opaque; only its SHA-256 is stored |

Every request verifies, in order: signature → expiry → `tokenVersion` matches `users.token_version` → `sessionId` is not in the Redis revocation deny-list → session not expired. A password change or "log out everywhere" bumps `token_version`, which invalidates every outstanding access token at once.

**Refresh reuse is treated as theft.** Presenting a refresh token whose `used_at` is already set revokes the entire session chain (`REFRESH_REUSE_DETECTED`), raises a `security_alerts` row, and returns `401 SESSION_REVOKED`.

#### 4.1.2 Login

```
POST /auth/login  { identifier, password, deviceLabel? }
```

Outcomes, all recorded in `login_attempts`:

- `200 { accessToken, user, activeRole }` + refresh cookie — no 2FA required, or a valid trusted-device cookie was presented.
- `200 { mfaRequired: true, challengeToken, factors: [{type, label}] }` — the challenge token is single-use, 5 minutes, and is **not** an access token. Followed by `POST /auth/login/mfa { challengeToken, factorType, code, trustDevice? }`.
- `403 ACCOUNT_UNVERIFIED` — restricted until email or mobile is verified (brief §16B).
- `423 ACCOUNT_LOCKED` with `Retry-After` — exponential back-off.
- `401 BAD_CREDENTIALS` — deliberately identical whether or not the account exists.

#### 4.1.3 Registration and verification

Self-registration (`POST /auth/register`) captures first/middle/last name separately, email, **landline and mobile**, and password (brief §16A), checks the password against a breached-password list, creates the user `PENDING_VERIFICATION`, and sends an OTP. A parent additionally supplies a **link code** or files a `guardian_link_request`; neither an admission number alone nor a guessed one grants access to a child (schema §6).

Staff never self-register: `POST /auth/invitations/accept` consumes an admin-issued token.

#### 4.1.4 Step-up

Sensitive actions require a **fresh** 2FA challenge within `security.stepUpMinutes` (E3), regardless of trusted-device status:

```
POST /auth/step-up { factorType, code }   → sets auth_sessions.step_up_verified_at
```

An endpoint marked † that is called without a fresh challenge returns `403 STEP_UP_REQUIRED`, and the client opens the challenge dialog and retries. The verified state is recorded on the audit row (`step_up_verified = true`), so "who approved this refund, and did they re-authenticate" is answerable from the log.

Required on: changing a published grade, generating a transcript, approving a refund or adjustment, changing a user's role, managing gateway credentials, and altering security settings.

### 4.2 Authorization — the contract

This is the part that must not be got wrong, so it is specified rather than described.

#### 4.2.1 The guard chain

Every `/api/v1` route passes through, in order:

1. **`JwtAuthGuard`** — token valid, session live (§4.1.1).
2. **`ActiveRoleGuard`** — resolves the assignment named by `X-Active-Role` or the session default, and rejects a revoked or expired assignment.
3. **`PermissionsGuard`** — reads the route's `@RequirePermission(code, condition)` metadata and checks `role_permissions` for the active assignment. A route with no such decorator **fails closed**: a startup assertion refuses to boot if any `/api/v1` controller method lacks either `@RequirePermission` or an explicit `@PublicWithinApp()` marker (used only by `/auth/*` and `/me`).
4. **`MfaPolicyGuard`** — blocks if the role `requires_mfa` and the user has not enrolled past `mfa_grace_until`; blocks † routes without a fresh step-up.
5. **`ScopeInterceptor`** — builds the `AccessScope` object and attaches it to the request.

#### 4.2.2 `AccessScope`

```ts
type AccessScope = {
  userId: string;
  baseRole: BaseRole;
  condition: 'ANY_IN_SCOPE' | 'ASSIGNED' | 'LINKED_CHILD' | 'SELF';
  scopeType: ScopeType;          // INSTITUTION | LEVEL | FACULTY | DEPARTMENT | CLASS_GROUP
  scopeId: string | null;
  linkedStudentIds: string[];    // resolved from student_guardians WHERE status='ACTIVE'
  assignedOfferingIds: string[]; // resolved from course_offering_teachers WHERE unassigned_at IS NULL
  classTeacherOfClassGroupIds: string[];
};
```

The two hot lookups are cached in Redis per session and invalidated on any write to `student_guardians` or `course_offering_teachers` (schema §28).

**The rule that makes this structural:** every repository method touching a sensitive model takes `scope: AccessScope` as a required first argument and folds it into the `WHERE` clause. There is no overload without it. A lint rule forbids importing `PrismaService` anywhere outside `*.repository.ts`, and a unit test asserts every sensitive repository method's signature. A developer cannot accidentally write an unscoped query; they would have to delete a rule to do it.

#### 4.2.3 Missing vs forbidden

When a caller requests a specific row they are not entitled to, the API returns **404**, not 403. A 403 would confirm the row exists — enough, over enough requests, to enumerate which admission numbers are real. 403 is reserved for *"this resource exists in your world but this action is above your permission"* (a teacher trying to publish reports).

#### 4.2.4 Row-Level Security (D5)

For requests whose active base role is `PARENT` or `STUDENT`, the handler runs inside a transaction that begins:

```sql
SET LOCAL app.user_id = '<uuid>';
```

RLS policies restrict rows to linked or own children on these tables:

`students`, `student_guardians`, `course_enrollments`, `student_attendance_records`, `student_attendance_summaries`, `report_cards`, `report_card_lines`, `report_card_line_components`, `student_period_insights`, `transcripts`, `fee_accounts`, `invoices`, `invoice_instalments`, `payments`, `ledger_entries`.

This is **defence in depth, not the primary control** — §4.2.2 is. It costs one transaction per parent/student request and buys the guarantee that a forgotten `WHERE` clause still cannot return another family's row. The application's runtime role is not `BYPASSRLS`; migrations run as a separate owner role.

#### 4.2.5 Adversarial tests

Every endpoint that accepts a resource id gets a test that calls it as parent B for parent A's child, as a teacher for an unassigned offering, and as an admin scoped to a different level — asserting 404/403 and an `outcome = 'DENIED'` audit row. These live beside the module's happy-path tests and are a merge requirement, per schema §3.5.

### 4.3 Draft versus published: two separate surfaces

Parents and students do not get a filtered view of staff endpoints. They get **different controllers backed by different repositories**:

| | Staff surface | Parent/student surface |
|---|---|---|
| Routes | `/api/v1/offerings/:id/marks`, `/results`, `/report-cards/:id` | `/api/v1/me/children/:ref/reports`, `/api/v1/me/reports` |
| Reads from | `marks`, `course_results`, `report_cards` (any status) | `report_cards WHERE status='PUBLISHED'`, `report_card_lines`, `report_card_line_components`, `offering_result_stats`, `student_period_insights` |
| Repository | `MarksRepository`, `ResultsRepository` | `PublishedRecordsRepository` — which has **no method that touches `marks` or `course_results`** |

A draft mark is therefore unreachable from a parent route by construction, not by a filter someone could forget (schema §3.5). Peer comparison reads `offering_result_stats` only, which is aggregate-only and suppressed for small cohorts (A26) — no endpoint exists that returns another student's individual score to a parent or student.

### 4.4 Scheduling writes and the conflict envelope

Manual timetable and exam edits follow a validate-then-commit pattern:

```
POST /timetables/:id/entries/validate   → 200 { ok: true } | 200 { ok: false, conflicts: [...] }
POST /timetables/:id/entries            → 201 | 409 with the same conflicts array
```

The validate endpoint powers the drag-and-drop UI's live "valid / invalid drop target" highlighting (brief §11B) without writing anything. The write endpoint re-checks inside the transaction; the database exclusion constraints (schema §3.4) are the final backstop, and a constraint violation is translated into the same envelope rather than surfacing as a Postgres error:

```json
"conflicts": [{
  "type": "TEACHER_DOUBLE_BOOKED",
  "resource": { "kind": "TEACHER", "id": "…", "name": "Mr Mensah" },
  "existing": { "entryId": "…", "classGroup": "SHS 2A", "course": "Mathematics",
                "day": "TUESDAY", "startTime": "08:00", "endTime": "08:40" },
  "message": "Mr Mensah is already teaching SHS 2A Mathematics at this time on Tuesday."
}]
```

Conflict types: `TEACHER_DOUBLE_BOOKED`, `ROOM_DOUBLE_BOOKED`, `CLASS_DOUBLE_BOOKED`, `ROOM_CAPACITY_EXCEEDED`, `TEACHER_UNAVAILABLE`, `OUTSIDE_BELL_SCHEDULE`, `NON_INSTRUCTIONAL_DAY`, `STUDENT_EXAM_CLASH`, `INVIGILATOR_DOUBLE_BOOKED`, `INVIGILATOR_ON_LEAVE`, `EXAM_VENUE_CAPACITY_EXCEEDED`. Soft violations (a teacher's `PREFER_NOT`, exceeding max periods per day) come back as `warnings` on a 200 — they inform, they do not block.

**Swaps** send both moves in one request (`PATCH /timetables/:id/entries:swap`), so the `DEFERRABLE` constraints validate at commit rather than failing halfway (schema §3.4).

### 4.5 Long-running work

Anything that cannot finish inside a request returns `202 Accepted`:

```json
{ "jobRunId": "job_…", "status": "QUEUED", "statusUrl": "/api/v1/jobs/job_…" }
```

The client polls `GET /jobs/:id` or subscribes to `job.progress` on the socket (§25). Applies to: timetable generation, exam scheduling and invigilation assignment, bulk report-card PDF generation and publishing, broadcasts, data exports, media transcoding, and holiday recomputation.

The **generate → review → apply** split matters for the schedulers: generation writes a *proposal* into `timetable_generation_runs.proposal` and touches nothing live. A separate, idempotent `POST /timetable-runs/:id/apply` — with a scope and an `appliesFrom` date — is what changes the working timetable, and it re-validates every placement (schema §11).

### 4.6 Payments

```
POST /payments/initiate          (parent, ‡, Idempotency-Key)
  → 201 { reference, authorizationUrl, accessCode, expiresAt, status: "INITIATED" }
```

The client redirects to `authorizationUrl` (Paystack hosted checkout, which covers Visa/Mastercard and MTN MoMo / Telecel Cash / AT Money in one flow). **No card data ever reaches this API** — there is no endpoint that accepts a PAN, CVV or PIN, and no column to store one (schema §19).

```
GET  /payments/transactions/:reference   → current status; the MoMo screen polls this
GET  /payments/return?reference=…        → records a BROWSER_RETURN event, then redirects
                                           to a result page. It NEVER credits anything.
POST /webhooks/paystack                  → the only path that can mark a payment successful
```

The webhook handler:

1. Reads the **raw** body — the route is registered with `rawBody: true` and excluded from the global JSON body parser, because the signature is computed over the exact bytes received.
2. Verifies `x-paystack-signature` = HMAC-SHA512(raw body, secret key) in constant time. An invalid signature is **stored** with `processing_status = 'REJECTED_BAD_SIGNATURE'` (it feeds the `WEBHOOK_BAD_SIGNATURES` alert) and never processed.
3. Inserts `webhook_events` with its `dedupe_key`. A unique violation means a replay: respond `200`, do nothing.
4. Returns `200` immediately and processes asynchronously. Gateways retry on timeout; holding the connection open while posting a ledger entry invites duplicates.
5. Processing re-verifies against Paystack's verify API, compares amount **and** currency against `payment_transactions.amount_minor`, and on mismatch parks the transaction in `AMOUNT_MISMATCH` for a human — never auto-credits.

A reconciliation sweep re-checks `INITIATED`/`PENDING` transactions past `expires_at` against the verify API before marking them `ABANDONED`, so a webhook lost in transit still settles correctly. Four independent unique constraints (schema §3.2) make a double credit impossible even if every layer above fails.

---

## How to read the catalogues (§5–§24)

Each row is one endpoint. **Permission** is the code from schema Appendix B; **Cond.** is the access condition the route declares (`ANY` = `ANY_IN_SCOPE`, `ASG` = `ASSIGNED`, `CHILD` = `LINKED_CHILD`, `SELF` = `SELF`, `—` = permission alone, no row entitlement). Markers: **⊕** writes an audit row · **†** needs fresh step-up 2FA · **‡** financial (2FA must be enrolled) · **(o)** offset-paginated · **(202)** returns a job.

---

## 5. Identity, account & security (schema §4)

### 5.1 Unauthenticated auth routes

| Endpoint | Notes |
|---|---|
| `POST /auth/register` | First/middle/last name, email, mobile, landline, password. Creates `PENDING_VERIFICATION`, sends OTP. Breached-password check. Always 202, never reveals whether the identifier was taken |
| `POST /auth/verify/request` | `{ channel }` — resend with cooldown |
| `POST /auth/verify/confirm` | `{ code }` or `{ linkToken }` → activates the account |
| `POST /auth/login` | §4.1.2 |
| `POST /auth/login/mfa` | `{ challengeToken, factorType, code, trustDevice? }` |
| `POST /auth/refresh` | Rotates; reuse revokes the session ⊕ |
| `POST /auth/logout` · `POST /auth/logout-all` | Deny-lists the session / bumps `token_version` ⊕ |
| `POST /auth/password/forgot` · `POST /auth/password/reset` | Always 202; reset revokes every session ⊕ |
| `GET /auth/invitations/:token` | Preview: who invited, which role — no account data |
| `POST /auth/invitations/accept` | Sets the password, activates, applies the role assignment ⊕ |
| `POST /auth/link-codes/redeem` | Parent claims a child. Generic error on a bad code; never confirms a student exists ⊕ |
| `POST /auth/guardian-link-requests` | Fallback when a parent has no code; creates a `PENDING` request for admin review |

### 5.2 The signed-in user

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /me` | — | Profile, all role assignments, active role, unread message/notification counts, time-aware greeting name (`preferredName ?? firstName`) — the payload every shell renders from |
| `PATCH /me` | — | Names, preferred name, gender, photo. Email/mobile are **not** editable here |
| `POST /me/active-role` | — | Switches dashboard context for a multi-role user (A2) |
| `GET` · `PATCH /me/preferences` | — | Theme, language, timezone, `defaultStudentId` (verified against an ACTIVE link), completed tours, dashboard layout |
| `PATCH /me/password` | — | Requires the current password; revokes other sessions ⊕ |
| `POST /me/contact/change/request` · `/confirm` | — | Email or mobile change with re-verification, per brief §16C ⊕ |
| `GET /me/sessions` · `DELETE /me/sessions/:id` · `DELETE /me/sessions` | — | Active sessions list and revocation ⊕ |
| `GET` · `DELETE /me/trusted-devices[/:id]` | — | ⊕ |
| `GET /me/mfa/factors` | — | *Built as `GET /me/security`:* the factors, recovery codes left, and whether the role requires two-factor and until when it may go without |
| `POST /me/mfa/totp/enrol` → `/confirm` | — † | Returns the QR provisioning URI once; confirm activates ⊕. *Enrolment needs a fresh step-up, so a stolen session cannot put its own phone on the account* |
| `POST /me/mfa/sms/enrol` → `/confirm` | — | For users without an authenticator app ⊕ |
| `DELETE /me/mfa/factors/:id` | — † | Cannot remove the last factor on a role that `requires_mfa` ⊕ |
| `POST /me/mfa/recovery-codes` | — † | Regenerates a batch, shown once, invalidating the previous ⊕ |
| `GET` · `PUT /me/notification-preferences` | — | Per event type × channel. Critical events are returned locked |
| `GET` · `POST /me/consents` | — | Notices shown and consents given (Act 843) |
| `GET /me/children` | — CHILD | A parent's linked children, with the opaque refs used everywhere else |
| `GET /me/dashboard` | — | Role-specific payload: a teacher's today/clock state/classes needing attendance; a parent's fee balance and new reports; a student's next class and exam |

---

## 6. Roles & permissions (schema §5)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /roles` (o) | `roles.manage` — | |
| `POST` · `PATCH` · `DELETE /roles[/:id]` | `roles.manage` † | System roles cannot be deleted or have `base_role` changed ⊕ |
| `GET /permissions` (o) | `roles.manage` — | The catalogue, grouped by module |
| `GET` · `PUT /roles/:id/permissions` | `roles.manage` † | **The RBAC matrix.** Rejects a grant outside the permission's `allowed_base_roles` ⊕ |
| `GET /users/:id/role-assignments` | `users.read` ANY | |
| `POST` · `DELETE /users/:id/role-assignments[/:assignmentId]` | `roles.assign` † | Only a superadmin may touch SUPERADMIN/ADMIN assignments (`admins.manage`). The last active superadmin cannot be revoked ⊕ |

---

## 7. People: staff, students, guardians (schema §6)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /students` | `students.read` ANY/ASG | Filter by level, class group, status, programme; trigram name search |
| `GET /students/:id` | `students.read` ANY/ASG | |
| `POST` · `PATCH /students[/:id]` | `students.manage` ANY | ⊕ |
| `DELETE /students/:id` | `users.delete` ANY † | Soft delete; confirmation dialog consequences come from `dependentCounts` on the GET ⊕ |
| `GET` · `PATCH /students/:id/welfare` | `students.welfare.read` ANY | Decrypts medical/allergy notes; every read is audited ⊕ |
| `GET /students/:id/guardians` | `students.read` ANY | |
| `POST` · `PATCH` · `DELETE /students/:id/guardians[/:linkId]` | `guardian_links.approve` ANY | Sets relationship, primary flag, notification and payment rights ⊕ |
| `POST /students/:id/link-codes` | `link_codes.issue` ANY | Returns the plaintext code **once**; only the hash is stored ⊕ |
| `GET /guardian-link-requests` (o) | `guardian_links.approve` ANY | The review queue |
| `POST /guardian-link-requests/:id/approve` · `/reject` | `guardian_links.approve` ANY | The matched student is shown only to the reviewing admin ⊕ |
| `GET /staff` | `users.read` ANY | Filter by department, level, employment status |
| `GET` · `POST` · `PATCH /staff[/:id]` | `users.read` / `users.create` / `users.update` ANY | Profile, staff number, work contacts, timetable load caps ⊕ |
| `POST /staff/invitations` | `users.create` ANY | Creates the `INVITED` user and sends the invitation ⊕ |
| `GET` · `PUT /me/contact-visibility` | `contact_visibility.manage_own` SELF | What parents may see. **Everything defaults to hidden** |
| `PUT /staff/:id/contact-visibility` | `contact_visibility.override` ANY | Admin restriction for safeguarding ⊕ |

---

## 8. Institution & academic structure (schema §7)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET` · `PATCH /institution` | `settings.manage` † | Name, logo, letterhead used on every PDF ⊕ |
| `GET /settings` · `PUT /settings/:key` | `settings.manage` † | Typed; unknown keys rejected; before/after audited ⊕ |
| `GET /levels` (o) · `POST` · `PATCH` | `academic_structure.*` | `period_type` cannot change once periods exist ⊕ |
| `GET` · `POST` · `PATCH /faculties`, `/departments`, `/programmes`, `/year-groups` (o) | `academic_structure.manage` ANY | ⊕ |
| `GET` · `PUT /programmes/:id/courses` | `academic_structure.manage` ANY | The curriculum grid |
| `GET` · `POST` · `PATCH /academic-years` (o) | `academic_years.manage` † | ⊕ |
| `POST /academic-years/:id/set-current` | `academic_years.manage` † | ⊕ |
| `GET` · `POST` · `PATCH /academic-periods` | `academic_years.manage` ANY | Terms **and** semesters, one surface. Overlap within a level is rejected by the database ⊕ |
| `POST /academic-periods/:id/status` | `academic_years.manage` ANY | `OPEN` → `MARKS_ENTRY_CLOSED` → `CLOSED` ⊕ |
| `GET` · `POST` · `PATCH /rooms` (o) | `rooms.manage` ANY | Teaching and exam capacities |
| `GET` · `POST` · `PATCH /courses` | `courses.manage` ANY | Catalogue. Credit hours required exactly when the level is semester-based ⊕ |
| `GET` · `POST` · `PATCH /class-groups` | `academic_structure.manage` ANY | Includes the class teacher |
| `GET` · `POST` · `DELETE /class-groups/:id/students` | `enrollments.manage` ANY | Class roster and progression ⊕ |
| `GET` · `POST` · `PATCH /course-offerings` | `offerings.manage` ANY | Snapshots credit hours, grading scale and assessment scheme at creation ⊕ |
| `PUT /course-offerings/:id/teachers` | `teacher_assignments.manage` ANY | **Rewrites timetable resource bookings in the same transaction**, so conflicts are re-validated and marks-entry rights change immediately ⊕ |
| `PUT /course-offerings/:id/audiences` | `offerings.manage` ANY | Which class groups attend |
| `GET` · `POST` · `DELETE /course-offerings/:id/enrollments` | `enrollments.manage` ANY | Rejects a level mismatch, a duplicate course in one period, and a second offering in the same option block ⊕ |
| `POST /course-offerings/:id/enrollments:bulk` | `enrollments.manage` ANY | Auto-enrol a whole class group |
| `GET /me/enrollments` | `academic_structure.read` SELF | A student's own registration |

---

## 9. Academic calendar & public holidays (schema §8)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /calendar/events` | `calendar.read` — | Filter by month/range, level, event type. Visibility filtered per role |
| `GET` · `POST` · `PATCH` · `DELETE /calendar/events[/:id]` | `calendar.manage` ANY | ⊕ |
| `POST /calendar/events/:id/publish` | `calendar.manage` ANY | `DRAFT` → `PUBLISHED`; fires reminders per `reminder_days_before` ⊕ |
| `GET` · `POST` · `PATCH /calendar/event-types` (o) | `calendar.manage` ANY | Admin-extendable; `blocks_classes` / `blocks_exams` live here |
| `GET /calendar/holidays?year=` | `calendar.read` — | Computed occurrences with their status |
| `POST /calendar/holidays/recompute?year=` | `holidays.manage` † (202) | Never overwrites `CONFIRMED` or admin-edited rows ⊕ |
| `POST /calendar/holidays/:id/confirm` | `holidays.manage` — | Confirms a `PROVISIONAL` date (Eid, Shaqq Day, midweek relocations) against the Ministry's list ⊕ |
| `POST` · `PATCH` · `DELETE /calendar/holidays[/:id]` | `holidays.manage` — | Ad-hoc declared holidays ⊕ |
| `GET` · `POST` · `PATCH /calendar/holiday-rules` (o) | `holidays.manage` † | Versioned by effective year, because the law changes ⊕ |
| `GET /calendar/non-instructional-days?from=&to=&levelId=` | `calendar.read` — | The single source the schedulers and attendance jobs consult |
| `GET` · `POST` · `DELETE /me/calendar-feeds` | `calendar.read` SELF | Issues the secret `.ics` URL; `SCHOOL` or `PERSONAL` scope |
| `GET /calendar/feed/:token.ics` | *token-authenticated* | No session — phone calendar apps cannot send headers. Rate-limited per token |
| `GET /calendar/events/:id.ics` | `calendar.read` — | Single-event export |

*Built so far, and where it differs:*

- *`GET /calendar/event-types`. `GET /calendar/events?from=&to=&levelId=&includeDrafts=` (`from` and `to` required, at most 400 days): pupils and parents see `PUBLIC` and `ALL_USERS` events, staff all of them; a cancelled event stays listed if it had been published; drafts only with `includeDrafts` and only for holders of `calendar.manage` (for anyone else it is ignored). With `levelId`, the whole school's events and that level's.*
- *`POST /calendar/events` makes a `DRAFT`; `PATCH` changes a draft or a published event (`levelId: null` is every level; `blocksClasses: null` goes back to the type's say); `POST /:id/publish`; `POST /:id/cancel` for a published event; `DELETE` a draft only (204). A term's event takes the term's level. Only an all-day event may stop lessons or exams (`422` otherwise). No reminders yet (notifications are not built).*
- *`GET /calendar/holidays?year=` answers `{ year, holidays[], toAnnounce[] }`: the year is worked out from the rules the first time it is read, and `toAnnounce` lists the announced holidays not yet entered. Every change needs `holidays.manage` (superadmin, fresh step-up): `POST /calendar/holidays/recompute?year=` answers the year, not 202 (it is quick); `POST /calendar/holidays { ruleId | name, date, provisional?, notes? }` enters an announced holiday (one a year, `409` for a second) or declares a one-off; `PATCH /:id { observedDate?, name?, notes? }` (a rule's holiday moves its day off by a week at most and keeps its name); `POST /:id/confirm { observedDate?, notes? }`; `DELETE /:id` deletes a declared one and marks a rule's `CANCELLED`, so working the year out again leaves it off. `GET /calendar/holiday-rules` is read-only.*
- *`GET /calendar/non-instructional-days?from=&to=&levelId=` (at most 400 days): with a level, the whole school's days and that level's own.*
- *Not built yet: event types by hand, holiday rules by hand, `.ics` feeds and exports.*

---

## 10. Staff attendance (schema §9)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /staff-attendance/me/today` | `staff_attendance.clock` SELF | Current state, policy in force, whether location is required |
| `POST /staff-attendance/clock-in` · `/clock-out` | `staff_attendance.clock` SELF | **The server timestamps it**; the body carries only optional `{ latitude, longitude, accuracyM }`. A rejected attempt is still recorded ⊕ |
| `GET /staff-attendance/me` | `staff_attendance.clock` SELF | Own history |
| `GET /staff-attendance` | `staff_attendance.read` ANY | Filter by date range, department, level, individual, status |
| `PATCH /staff-attendance/days/:id` | `staff_attendance.correct` ANY | Correction **requires a reason**; the original clock events are never altered ⊕ |
| `GET /staff-attendance/export` | `data.export` ANY (202) | CSV/PDF via `data_exports` ⊕ |
| `GET` · `POST` · `PATCH /staff-attendance/policies` (o) | `staff_attendance.policy.manage` † | Expected start, grace, workdays, location enforcement ⊕ |
| `GET` · `POST` · `PATCH · DELETE /campus-geofences`, `/campus-networks` (o) | `staff_attendance.policy.manage` † | ⊕ |
| `GET` · `POST` · `PATCH /staff-leave` | `staff_leave.manage` ANY / SELF | Approved leave suppresses absence marking and excludes the teacher from invigilation ⊕ |

---

## 11. Student attendance (schema §10)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /class-sessions?date=&mine=true` | `student_attendance.record` ASG | **A teacher's "attendance still to take today"** — the primary teacher action |
| `POST /class-sessions` | `student_attendance.record` ASG | Ad-hoc or make-up session |
| `PATCH /class-sessions/:id` | `student_attendance.record` ASG | Cancel, change room, record a substitute |
| `GET /class-sessions/:id/register` | `student_attendance.record` ASG | The roster with any marks already recorded |
| `PUT /class-sessions/:id/register` | `student_attendance.record` ASG | **Bulk submit** `[{ studentId, status, minutesLate?, excuseNote? }]`; sets `attendance_submitted_at`, updates summaries in the same transaction, and notifies guardians of absences ⊕ |
| `PATCH /attendance-records/:id` | `student_attendance.correct` ANY | Post-hoc correction with `version` ⊕ |
| `GET /students/:id/attendance` | `student_attendance.read` ANY/ASG | History, keyset by date |
| `GET /me/attendance` · `GET /me/children/:ref/attendance` | `student_attendance.read` SELF/CHILD | Student and parent views |
| `GET /attendance/summaries` | `student_attendance.read` ANY | Aggregates per class/offering/student |
| `GET /attendance/flags` | `attendance_flags.manage` ANY | Chronic absenteeism queue for the admin dashboard |
| `POST /attendance/flags/:id/acknowledge` · `/resolve` | `attendance_flags.manage` ANY | ⊕ |

*As built with timetable stage T3: lessons come from the published timetable (§12). `GET /class-sessions?pending=true` is a lesson from the timetable that has started, or one a teacher added, whose register is not taken and which is not cancelled; `?from=&to=` lists the fortnight ahead too. Each lesson carries `timetableId` (null if added by hand) and `roomId`. `PATCH /class-sessions/:id { status: CANCELLED, cancellationReason }` cancels one that did not happen (a reason is required), and `{ status: SCHEDULED }` puts it back; a lesson whose register was taken cannot be cancelled (`409`). Changing the room or recording a substitute are not built yet. Taking the register marks the lesson `HELD`.*

---

## 12. Class timetable (schema §11)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET` · `POST` · `PATCH /bell-schedules[/:id]` (o) | `timetable.edit` ANY | With slots; overlapping slots are rejected by the database ⊕ |
| `GET` · `PUT /me/unavailability` | `teacher_availability.manage` SELF | A teacher's own hard/soft constraints |
| `GET /timetables/:academicPeriodId` | `timetable.read` — | The working timetable |
| `POST /timetable-runs` | `timetable.generate` ANY (202) | `{ scope: FULL\|CLASS_GROUPS\|TEACHERS\|OFFERINGS, scopeIds[], parameters }` — writes a **proposal**, changes nothing live ⊕ |
| `GET /timetable-runs/:id` | `timetable.generate` ANY | Proposal, `unplaced[]` with reason codes, soft-constraint `warnings[]`, metrics |
| `POST /timetable-runs/:id/apply` | `timetable.generate` ANY (202) | `{ scope, scopeIds[], appliesFrom }`. Replaces non-locked entries in scope only; past entries are retired, never deleted ⊕ |
| `POST /timetable-runs/:id/discard` | `timetable.generate` ANY | |
| `POST /timetables/:id/entries/validate` | `timetable.edit` ANY | Dry run for drag-and-drop; returns the §4.4 conflict list |
| `POST` · `PATCH` · `DELETE /timetables/:id/entries[/:entryId]` | `timetable.edit` ANY | Manual override, re-validated; `version` for optimistic concurrency ⊕ |
| `PATCH /timetables/:id/entries:swap` | `timetable.edit` ANY | Both moves in one transaction (deferred constraints) ⊕ |
| `POST /timetables/:id/entries/:entryId/lock` | `timetable.edit` ANY | Pinned entries survive partial regeneration |
| `POST /timetables/:id/publish` | `timetable.publish` ANY (202) | Snapshots a version, generates PDFs, notifies affected users ⊕ |
| `GET /timetables/:id/versions` · `/versions/:v` | `timetable.read` ANY | History and "what changed" |
| `GET /timetables/me` | `timetable.read` SELF | A teacher's or student's own grid |
| `GET /timetables/me/children/:ref` | `timetable.read` CHILD | |
| `GET /timetables/:id/export.pdf?view=class\|teacher\|room` | `timetable.read` — (202) | Printable grid, not a screenshot |

*Built so far (stage T1: rooms, bell schedules, the working timetable by hand; stage T2: the generator), and where it differs:*

- *`GET` · `POST /rooms`, `PATCH /rooms/:id` (`rooms.manage` ANY; reading under `timetable.read`). Rooms are optional: an entry's room may be left out, and a school that does not plan rooms timetables without them. A shared space is never booked.*
- *`GET` · `POST /bell-schedules`, `PATCH /bell-schedules/:id` (slots replaced whole, and only while no timetable uses the schedule). A level's first schedule is its default. Slot indexes are given by time order.*
- *`GET` · `PATCH /course-offerings/:id/timetabling` (`offerings.manage` ANY): periods a week, session length (2 = a double period), required room type, preferred room, option block, and its classes, written to `course_offering_audiences` (one class for a JHS/SHS term).*
- *`GET` · `PUT /me/unavailability` (`teacher_availability.manage` SELF), and `GET /staff/:userId/unavailability` (`timetable.edit` ANY).*
- *`POST /timetables { academicPeriodId, bellScheduleId? }` starts a term's timetable (default schedule if none named); `GET /timetables/:academicPeriodId` is the working timetable with every subject still to place. A lesson is placed by its first bell slot (`startSlotId`) and covers the subject's session length in consecutive teaching slots, never across a break. `validate` takes `exceptEntryId` for checking a move. Conflicts come back as `409 SCHEDULING_CONFLICT` with `conflicts[]` (§4.4), plus `ROOM_NOT_AVAILABLE` (a room kept for another level); warnings add `TEACHER_PREFERS_NOT`, `SAME_SUBJECT_TWICE_A_DAY`, `MORE_THAN_PERIODS_PER_WEEK`, `ROOM_TYPE_MISMATCH`, `NO_TEACHER`, `NO_CLASS`. Delete answers 204; a pinned lesson must be unpinned first.*
- *Bookings are written by triggers, never by the API: on every entry change, and whenever an offering's teachers, classes or option block, or a room's shared-space flag, change. So giving a teacher a subject that clashes with their lessons is refused (`409 SCHEDULING_CONFLICT`).*
- *`POST /timetables/:id/publish` is synchronous (no PDFs or notifications yet). `GET /timetables/me` (teacher or pupil, `timetable.read` SELF) and `GET /timetables/me/children/:ref` (`timetable.read` CHILD) read the latest PUBLISHED version of each term running today, or the latest term between terms.*
- *Stage T2, the generator. `POST /timetable-runs { timetableId, scope, scopeIds[], timeLimitSeconds? (1–60, default 8), maxPeriodsPerDay? (default 6), seed? }` answers `202` with the run `QUEUED`. It is made once the response has gone, in the API process (there is no job queue yet, so no `jobRunId`): poll `GET /timetable-runs/:id` until `SUCCEEDED`, `PARTIAL` or `FAILED`. One run at a time per timetable (`409 STATE_INVALID`); one left `QUEUED` or `RUNNING` for ten minutes is marked `FAILED`. `GET /timetables/:id/runs` lists the last 50.*
- *A run replaces every lesson of the subjects in its scope except pinned ones, which count towards what the subject needs, and works around everything else, including what the same teachers, classes and rooms have on other timetables (A17). Option-block electives may share a class's time (A18). `unplaced[]` reasons: `TEACHER_BUSY`, `CLASS_BUSY`, `TEACHER_UNAVAILABLE`, `NO_ROOM`, `WEEK_FULL` (every time left is next to its own lessons), `NO_SLOTS` (no run of periods that long without a break). `warnings[]`: `NO_TEACHER`, `NO_CLASS`, `SAME_SUBJECT_TWICE_A_DAY`, `TEACHER_PREFERS_NOT`, `TEACHER_LONG_DAY`. Each comes with a sentence to show.*
- *`POST /timetable-runs/:id/apply { appliesFrom? }` answers `200`, not 202 (it is quick enough to wait for), with `{ placed, replaced, appliesFrom }`. It applies the run's own scope: to apply for fewer classes, generate for fewer. Before the term starts, the replaced lessons are taken off and the whole term changes (`appliesFrom` null). Once it has started, they end the day before `appliesFrom` (default today, never in the past) and the new ones begin that day. Refused with `409` if the lessons it replaces were changed, pinned or unpinned since it was made, if a teacher has since become unavailable at one of its times or a room has been taken out of use, or if anything else now clashes (the exclusion constraint). It is idempotent without an `Idempotency-Key`: applying an `APPLIED` run answers what the first apply did. `POST /timetable-runs/:id/discard` answers the run.*
- *Stage T3, dated lessons. Lessons (`class_sessions`) are made from each timetable's PUBLISHED version for today and the 13 days after, inside the term, never on a day in `non_instructional_days` that blocks classes for the level (a holiday counts while provisional too). With no job runner yet, this happens when `GET /class-sessions` is read and when a timetable is published; a calendar change makes it happen again on the next read. A published version now carries each lesson's `validFrom`/`validTo` and keeps lessons that end in the days ahead, so a timetable applied after the term began dates the old lessons to the day before the new ones; `GET /timetables/me` shows the week as it runs today. History is never changed: a lesson that has started, been taken or been cancelled stays; one ahead moves with its lesson, takes its new room, or goes. Days nobody read are filled in on the next read, from the day after the last dated.*
- *Not built yet: PDFs, soft-constraint weights as parameters.*

---

## 13. Examinations & invigilation (schema §12)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET` · `POST` · `PATCH /exam-periods[/:id]` | `exams.schedule` ANY | Ratio settings: `studentsPerInvigilator`, `minInvigilatorsPerRoom`, `avoidOwnSubject` ⊕ |
| `GET` · `POST` · `PATCH` · `DELETE /exam-periods/:id/slots` | `exams.schedule` ANY | Admins define sittings; the scheduler does not invent start times (A22) |
| `GET` · `POST` · `PATCH /exam-periods/:id/papers` | `exams.schedule` ANY | With the offerings that sit each paper |
| `POST /exam-runs` | `exams.schedule` ANY (202) | `kind: PAPERS \| SEATING \| INVIGILATION \| ALL` → proposal ⊕ |
| `GET /exam-runs/:id` · `POST /exam-runs/:id/apply` · `/discard` | `exams.schedule` ANY (202) | Same review-then-apply split as the timetable ⊕ |
| `POST /exam-papers/:id/schedule/validate` | `exams.schedule` ANY | Student clash, venue capacity, duration vs slot |
| `PATCH /exam-papers/:id` | `exams.schedule` ANY | Manual placement, re-validated ⊕ |
| `GET` · `POST` · `PATCH /exam-venue-sessions` | `exams.schedule` ANY | Room × slot; capacity summed across papers |
| `GET /exam-periods/:id/invigilation` | `invigilation.assign` ANY | The duty roster under construction |
| `POST` · `PATCH` · `DELETE /invigilation-assignments[/:id]` | `invigilation.assign` ANY | **Sick-leave swap**: `replaced_by` keeps the history; conflicts re-validated ⊕ |
| `PUT /exam-periods/:id/invigilator-eligibility` | `invigilation.assign` ANY | Overrides only; everyone teaching is eligible by default |
| `POST /exam-periods/:id/publish` | `exams.publish` ANY (202) | Refuses while any venue session is short of its required invigilators, or any paper is unscheduled — the failure lists exactly what is missing ⊕ |
| `GET /exam-periods/:id/timetable?classGroupId=` | `exams.read` ANY | Student-facing exam timetable |
| `GET /me/exams` · `GET /me/children/:ref/exams` | `exams.read` SELF/CHILD | Date, time, venue, seat |
| `GET /me/invigilation` | `invigilation.read_own` SELF | A teacher's duties — **read-only**, per brief §2 |
| `GET /exam-periods/:id/export.pdf?view=timetable\|roster` | `exams.read` ANY (202) | |

---

## 14. Assessment, marks & results (schema §13)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET` · `POST` · `PATCH /grading-scales[/:id]` (o) | `grading_scales.manage` † | With bands. **Editing a scale in use creates a new version**; it never rewrites history ⊕ |
| `POST /grading-scales/:id/activate` | `grading_scales.manage` † | Checks exactly one band starts at 0 ⊕ |
| `GET /grading-scales/active` | `assessment_schemes.manage` ANY | *Added during the build.* The ACTIVE scales, so whoever sets a subject's marking can choose one. Read-only, so no step-up: the † guards changes, which restate grades |
| `GET` · `POST` · `PATCH /assessment-schemes[/:id]` (o) | `assessment_schemes.manage` ANY | Components and weights. **No 70/30 is hardcoded** ⊕ |
| `POST /assessment-schemes/:id/activate` | `assessment_schemes.manage` ANY | Weights must total exactly 100.00 ⊕ |
| `GET /offerings/:id/marks-grid` | `marks.read` ASG | **The marks-entry screen**: students × components, each cell with its current value, `maxRawScore`, and `version`. Includes the deadline and whether entry is still open |
| `PUT /offerings/:id/marks` | `marks.enter` ASG | Bulk upsert `[{ courseEnrollmentId, componentId, rawScore \| specialCode, version }]`. Per-cell `version` means two teachers editing the same grid get `409 VERSION_CONFLICT` on the specific cells only, not a lost update. Rejects a score above `maxRawScore`, and any write after `results_locked_at` ⊕ |
| `GET /marks/:id/revisions` | `marks.read` ASG | Every change, from the first draft — what answers a disputed score |
| `POST /offerings/:id/results/compute` | `marks.enter` ASG | Totals, grades, positions from the snapshot scheme and scale |
| `GET /offerings/:id/results` | `marks.read` ASG/ANY | Draft layer — **never reachable from a parent or student route** (§4.3) |
| `PATCH /course-results/:id` | `marks.enter` ASG | Teacher remark (≤ 500 chars) |
| `POST /offerings/:id/results/submit` | `results.submit` ASG | Teacher declares the offering finished; refuses while any required component is unscored ⊕ |
| `POST /grade-amendments` | `grades.amend.request` ASG/ANY | Post-publication change request, reason mandatory ⊕ |
| `POST /grade-amendments/:id/approve` · `/reject` | `grades.amend.approve` ANY † | **Approver ≠ requester** (database CHECK). Approval reissues the report card as a new version ⊕. *Class positions stay as published: moving one pupil would silently make classmates' published cards wrong* |
| `GET /grade-amendments` (o) | `grades.amend.approve` ANY | The pending queue. *Built under `reports.review` ANY: `grades.amend.approve` carries a step-up, and looking at the queue is not deciding* |
| `GET /course-offerings/:id/grade-amendments` | `grades.amend.request` ASG | *Added during the build:* a teacher's requests for a subject they teach, and what became of them |

---

## 15. Terminal reports (schema §14)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `POST /report-batches` | `reports.review` ANY (202) | `{ academicPeriodId, classGroupId }` — builds `DRAFT` cards from submitted results, with attendance summaries and class statistics ⊕ |
| `GET /report-batches` (o) · `GET /report-batches/:id` | `reports.review` ANY | Progress per class: results submitted, cards built, signoffs collected |
| `PATCH /report-cards/:id` | `reports.review` ANY / ASG | Conduct, attitude, interest, class-teacher and head remarks, promotion decision — **editable only while `DRAFT`** ⊕ |
| `POST /report-cards/:id/signoff` · `POST /report-batches/:id/signoff` | `reports.sign` ANY/ASG | Class teacher, HOD, head of school, dean, registrar ⊕ |
| `POST /report-batches/:id/review` | `reports.review` ANY | `DRAFT` → `ADMIN_REVIEWED` ⊕ |
| `POST /report-batches/:id/publish` | `reports.publish` ANY (202) | **Freezes every card**, generates and hashes PDFs, computes `offering_result_stats` and `student_period_insights`, notifies guardians. Idempotency-Key required. The confirmation dialog is driven by the dry-run counts this returns ⊕ |
| `POST /report-cards/:id/withdraw` | `reports.publish` ANY † | Pulls a published card back with a reason; the parent-visible list updates immediately ⊕ |
| `GET /report-cards/:id` | `reports.read` ANY/ASG | Staff view, any status |
| `GET /report-cards/:id/pdf` | `reports.read` ANY/ASG | |
| `GET /report-cards/:id/revisions` | `reports.read` ANY | Superseded published versions |
| `GET /me/reports` · `GET /me/reports/:ref/pdf` | `reports.read` SELF | **Published only, by construction** (§4.3) |
| `GET /me/children/:ref/reports` · `…/reports/:reportRef/pdf` | `reports.read` CHILD | Published only |

---

## 16. Transcripts (schema §15)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `POST /transcripts` | `transcripts.generate` ANY † (202) | `{ studentId, type: OFFICIAL\|STUDENT_COPY, scopeLevelId?, upToAcademicPeriodId, purpose? }`. Built **only from published report cards**; records the source versions for provenance ⊕ |
| `GET /transcripts?studentId=` (o) | `transcripts.generate` ANY | Issued history |
| `GET /transcripts/:id` · `/pdf` | `transcripts.generate` ANY / `transcripts.read_own` SELF/CHILD | **Every view and download writes a `transcript_access_logs` row** — who, when, for which student ⊕ |
| `POST /transcripts/:id/revoke` | `transcripts.revoke` ANY † | Public verification then reports it revoked ⊕ |
| `GET /me/transcripts` · `GET /me/children/:ref/transcripts` | `transcripts.read_own` SELF/CHILD | |
| `GET /public/v1/transcripts/verify/:code` | *public, rate-limited* | Confirms authenticity — holder name, serial, issue date, revocation status. **Never the grades.** Logged as `VERIFIED_PUBLICLY` with a null actor |

---

## 17. Performance analytics (schema §16)

All peer figures come from `offering_result_stats`, which is aggregate-only and suppressed below the minimum cohort size (A26). **No endpoint in this module can return another student's individual score.**

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /me/children/:ref/analytics/overview` | `analytics.read` CHILD | The parent portal's core screen: overall average, position, attendance, trend, and `strengths[]` / `weaknesses[]` / `movers[]` / `attendanceLinks[]` / `componentInsights[]` from `student_period_insights` |
| `GET /me/children/:ref/analytics/performance?subject=&from=&to=` | `analytics.read` CHILD | Score per subject across terms and years — the trajectory chart |
| `GET /me/children/:ref/analytics/comparison?periodId=` | `analytics.read` CHILD | Student vs class **average** and **highest**, plus the anonymised distribution histogram and a radar profile. Suppressed fields come back explicitly as `null` with `suppressedReason: 'COHORT_TOO_SMALL'`, so the UI explains rather than showing a blank chart |
| `GET /me/children/:ref/analytics/attendance-trend` | `analytics.read` CHILD | Attendance % per period beside performance |
| `GET /me/analytics/*` | `analytics.read` SELF | The same five views for a student's own record |
| `GET /me/children/:ref/analytics/export.pdf` | `analytics.read` CHILD (202) | The printable summary from brief §13B ⊕ |
| `GET /analytics/institution?levelId=&periodId=` | `analytics.institution.read` ANY | Cohort performance for admins |

**Plain language is a payload concern, not a frontend afterthought.** Insights are returned as `{ messageKey, params }` pairs (e.g. `{ messageKey: 'SUBJECT_IMPROVED_ABOVE_CLASS', params: { subject: 'Mathematics', delta: 8 } }`), which the client renders in the user's language as "Mathematics improved by 8 points since last term, and is now above the class average." Thresholds come from `settings` (A25), never from constants in the client.

---

## 18. Notifications & SMS (schema §17)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /notifications?unread=&studentRef=` | — SELF | The bell dropdown and inbox; keyset |
| `POST /notifications/:id/read` · `POST /notifications/read-all` · `POST /:id/archive` | — SELF | |
| `GET /notification-event-types` | — | Drives the preferences screen; critical events flagged `locked` |
| `GET` · `POST` · `PATCH /notification-templates[/:id]` (o) | `templates.manage` † | `{{variable}}` substitution; SMS bodies are checked against the GSM-7/UCS-2 segment budget at save time and the estimate is returned ⊕ |
| `POST /notification-templates/:id/preview` | `templates.manage` — | Renders with sample variables; returns segments and encoding |
| `POST /broadcasts` · `PATCH /broadcasts/:id` | `broadcasts.send` ANY | Draft a targeted message ⊕ |
| `POST /broadcasts/:id/preview` | `broadcasts.send` ANY | **Recipient count, segment count and estimated cost before sending** (brief §14) — no messages leave |
| `POST /broadcasts/:id/send` | `broadcasts.send` ANY (202) | Idempotency-Key required. Queued through BullMQ, never sent inside the request. Honours opt-outs for non-critical and promotional messages ⊕ |
| `POST /broadcasts/:id/cancel` | `broadcasts.send` ANY | Cancels what has not yet left the queue ⊕ |
| `GET /broadcasts` (o) · `GET /broadcasts/:id` | `broadcasts.send` ANY | Status counts by delivery state |
| `GET /message-deliveries?status=&channel=&from=` | `delivery_reports.read` ANY | **The delivery dashboard.** Recipient addresses are masked; `SECURITY`-category bodies are null by design (OTP text is never stored) |
| `GET /message-deliveries/stats` | `delivery_reports.read` ANY | Sent/delivered/failed and cost per period |
| `GET` · `POST` · `PATCH /integration-providers[/:id]` | `providers.manage` † | SMS, email and payment gateways. **Credentials are write-only — the API never returns them**, only whether they are set ⊕ |
| `POST /integration-providers/:id/test` | `providers.manage` † | Sends a test message to the caller's own verified number ⊕ |
| `GET` · `POST` · `DELETE /sms-opt-outs` | `delivery_reports.read` ANY | STOP-keyword and manual opt-outs |

---

## 19. Communication (schema §18)

**The isolation rule for this whole module:** every parent-facing endpoint validates `(linked child, staff member)` against `v_student_staff_connections` before doing anything. A parent cannot message, view contact details for, complain about, or book with a staff member unconnected to their own child.

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /me/children/:ref/staff` | `messaging.use` CHILD | **The profile cards**: name, role, subjects handled for this child, and only the contact details that staff member has chosen to expose. Returns `canCall` / `canSms` / `workPhone` etc. — the client renders `tel:` and `sms:` links from these, and gets nothing to render when consent is off |
| `GET /conversations?studentRef=&unread=` | `messaging.use` — | **The unified inbox**, all threads regardless of who started them |
| `POST /conversations` | `messaging.use` — | `{ participantUserId, studentRef, subject }`. A thread opened by a parent **must** name a child (schema §18) |
| `GET /conversations/:id/messages` | `messaging.use` — | Keyset, newest first |
| `POST /conversations/:id/messages` | `messaging.use` — | Body ≤ 5000 chars plus `fileIds[]`. Emits over the socket and, if unread past the window, falls back to email/SMS |
| `POST /conversations/:id/read` | `messaging.use` — | Read receipts derive from `last_read_message_id` |
| `PATCH` · `DELETE /messages/:id` | `messaging.use` — | Edit keeps the previous body; delete **hides**, never erases (A35) |
| `POST /messages/:id/report` | `messaging.use` — | Safeguarding flag ⊕ |
| `POST /group-messages` | `group_messages.send` ASG | A class teacher writes once; **each parent receives a private thread**, so no parent sees another's reply or number ⊕ |
| `GET /conversations/:id` *(admin review)* | `messaging.moderate` ANY | Safeguarding review — **each admin read of someone else's thread is itself audited** ⊕ |
| `POST /conversations/:id/lock` | `messaging.moderate` ANY | ⊕ |
| `GET /message-reports` (o) · `PATCH /message-reports/:id` | `messaging.moderate` ANY | Moderation queue ⊕ |
| `GET /conversation-escalations` | `messaging.moderate` ANY | Parent messages unanswered past `messaging.escalationHours` (default 48) — the "nothing sits ignored" queue |
| `POST /conversation-escalations/:id/resolve` | `messaging.moderate` ANY | ⊕ |
| `GET` · `POST` · `PATCH /announcements[/:id]` | `announcements.publish` ANY | Structured blocks, never raw HTML ⊕ |
| `POST /announcements/:id/publish` | `announcements.publish` ANY (202) | Optional SMS/email fan-out via a broadcast ⊕ |
| `GET /me/announcements` · `POST /:id/read` | — | Targeted at the caller's role, level or class |
| `GET /feedback-categories` | `feedback.submit` — | |
| `POST /feedback` | `feedback.submit` CHILD | Complaint, concern, suggestion or commendation. Returns the **reference number** the parent tracks it by ⊕ |
| `GET /me/feedback` · `GET /me/feedback/:ref` | `feedback.submit` SELF | Status and the official response — internal notes are never included |
| `GET /feedback?status=&priority=` | `feedback.manage` ANY | **The admin queue with ageing.** Every submission is visible to administration, including those addressed to a teacher |
| `GET /feedback/assigned-to-me` | `feedback.manage` ASG | A teacher's own, where `visible_to_target` |
| `POST /feedback/:id/acknowledge` · `/assign` · `/status` · `/respond` | `feedback.manage` ANY | `SUBMITTED → ACKNOWLEDGED → UNDER_REVIEW → RESOLVED` ⊕ |
| `GET` · `POST` · `PATCH` · `DELETE /me/availability-rules` | `availability.manage_own` SELF | Recurring office hours |
| `GET` · `POST` · `DELETE /me/availability-slots` | `availability.manage_own` SELF | One-off slots; block or cancel |
| `GET /staff/:id/availability?from=&to=` | `appointments.book` CHILD | Open slots a parent may book — gated by the connections view |
| `POST /appointments` | `appointments.book` CHILD | `{ staffUserId, slotId, studentRef, mode, reason }`. **The slot is held while pending** and auto-expires after `appointments.holdHours` ⊕ |
| `GET /me/appointments?status=` | `appointments.book` / `manage_own` SELF | Both sides |
| `POST /appointments/:id/accept` · `/decline` · `/propose-time` | `appointments.manage_own` SELF | Decline requires a reason; proposing holds the new slot ⊕ |
| `POST /appointments/:id/accept-proposal` · `/cancel` | `appointments.book` SELF | ⊕ |
| `POST /appointments/:id/complete` · `/no-show` | `appointments.manage_own` SELF | |
| `GET` · `POST /appointments/:id/notes` | `appointments.manage_own` SELF | Staff-only unless explicitly shared with the parent (A38) |
| `GET /appointments/:id.ics` | `appointments.book` SELF | Calendar export for both parties |

---

## 20. Fees, invoicing & payments (schema §19)

### 20.1 Configuration and billing

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET` · `POST` · `PATCH /fee-categories` (o) | `fee_items.manage` ‡ | ⊕ |
| `GET` · `POST` · `PATCH /fee-items` (o) | `fee_items.manage` ‡ | Targeting by level, year group, programme, class, boarding status, new-students-only. **The amount cannot change once an issued invoice references it** — create a new item ⊕ |
| `GET` · `POST` · `PATCH /discount-schemes` (o) | `discounts.manage` ‡ | Scholarships, bursaries, sibling and staff-child discounts ⊕ |
| `POST /student-discount-awards` · `/:id/approve` | `discounts.manage` ‡ | Two-person: approver ≠ requester ⊕ |
| `POST /invoices/generate` | `invoices.issue` ‡ (202) | `{ academicPeriodId, classGroupId? , dryRun }`. A dry run returns the per-student preview and totals **before** anything is issued ⊕ |
| `POST /invoices/:id/issue` | `invoices.issue` ‡ | `DRAFT` → `ISSUED`, posts `INVOICE_CHARGE` debits and `DISCOUNT_CREDIT` credits to the ledger. **After this, lines and totals are immutable** ⊕ |
| `POST /invoices/:id/void` | `invoices.void` †‡ | Reverses with counter-entries; never deletes ⊕ |
| `POST /invoices/:id/instalments` | `invoices.issue` ‡ | Split by template or explicit schedule; must total the invoice ⊕ |
| `POST /invoices/:id/opt-in` | `fees.pay` CHILD | Parent opts into an optional item before issue; afterwards it becomes a supplementary invoice (A29) |
| `GET /invoices/:id` | `fees.read` ANY/CHILD | |

### 20.2 Paying

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /me/children/:ref/fees` | `fees.read` CHILD | Balance, current invoice, instalments due, overdue warnings |
| `POST /payments/initiate` | `fees.pay` CHILD ‡ | §4.6. Idempotency-Key required |
| `GET /payments/transactions/:reference` | `fees.pay` SELF | Polled while MoMo approval is pending |
| `GET /payments/return` | *session optional* | Records `BROWSER_RETURN`, redirects. **Credits nothing** |
| `POST /payments/offline` | `payments.record_offline` ‡ | Bursar records cash, cheque or bank transfer with evidence. The same slip number cannot be recorded twice ⊕ |
| `GET /payments/:id/receipt.pdf` | `fees.read` ANY/CHILD | Unique receipt number |
| `GET /me/children/:ref/payments` | `fees.read` CHILD | Payment history |
| `GET /fee-accounts/:id/ledger` | `finance.reports.read` ‡ | The append-only statement, keyset |
| `POST /refunds` · `POST /refunds/:id/approve` | `refunds.request` / `refunds.approve` †‡ | Approver ≠ requester, fresh 2FA ⊕ |
| `POST /adjustments` · `POST /adjustments/:id/approve` | `adjustments.request` / `adjustments.approve` †‡ | Debits, credits, write-offs — same two-person rule ⊕ |
| `GET /me/fees` | `fees.read` SELF | A student's own balance, read-only |

### 20.3 Finance reporting

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /finance/collections?levelId=&classGroupId=&periodId=` | `finance.reports.read` ‡ | Billed vs collected vs outstanding |
| `GET /finance/defaulters` | `finance.reports.read` ‡ | From `v_fee_account_ageing`: 0–30 / 31–60 / 61–90 / 90+ buckets |
| `GET /finance/export?type=` | `data.export` ‡ (202) | CSV/PDF through `data_exports` ⊕ |
| `GET /finance/risk-flags` · `PATCH /:id` | `finance.reports.read` ‡ | Velocity, repeated failures, amount mismatches ⊕ |
| `GET /finance/reconciliation` | `finance.reports.read` ‡ | Nightly ledger re-computation and hash-chain verification results |

*Built so far (stage 1: price list, bills, ledger, offline payments), and where it differs from the tables above:*

- *Bills are issued a term (and optionally a class) at a time: `POST /invoices/issue { academicPeriodId, classGroupId?, dueDate }` numbers every draft (`INV-YYYY-000001`, gap-free), freezes it, and posts one `INVOICE_CHARGE` per line. `POST /invoices/generate` answers 200, not 202: it is quick enough to wait for. A dry run is the default.*
- *`GET /invoices?academicPeriodId=&classGroupId=&status=` lists bills; `GET /fee-accounts/:studentId` is a pupil's balance, bills and payments together, standing in for `GET /invoices/:id`.*
- *An optional item is on the bill with `optedIn: false` and is not charged; the opt-in route is not built yet.*
- *A payment pays the oldest unpaid instalment first; what is left is credit, which pays the next bill as soon as it is issued. Receipts (`RCT-YYYY-000001`) are a printable page in the app; there is no PDF yet. Family receipts come inside `/me/children/:ref/fees` and `/me/fees`.*
- *The database keeps the books, not the API: ledger entries are append-only, each numbered, balanced and hash-chained by a trigger whatever is sent; an issued bill, a payment's core fields and a billed price cannot change. `GET /finance/reconciliation` runs on demand, not nightly.*
- *`GET /finance/collections?academicPeriodId=` groups by class. The ledger is one list, not keyset pages.*

*Stage 2 (discounts, scholarships, instalment plans):*

- *`GET` · `POST /discount-schemes`, `PATCH /discount-schemes/:id` (`discounts.manage` ‡). A scheme is a percentage of each line it covers (in basis points, optionally capped per bill) or a fixed amount per bill spread over those lines; it covers chosen fee categories, or all. **What a scheme is worth, and what it covers once awarded, cannot change** (trigger): only its name, sponsor and whether it is offered.*
- *`GET` · `POST /student-discount-awards`, `POST /:id/approve`, `POST /:id/revoke` (`discounts.manage` ‡). Every award needs two people (A31): the approver is never the requester (CHECK as well as the API) and must have a fresh step-up. `requires_approval` is always true: one person alone never gives a discount. An award runs from one term to another (or until revoked), by start date, and may carry the pupil's own value of the scheme's kind. Its terms never change once asked for; its status only moves forward; it is never deleted (trigger). Revoking a waiting award turns it down; revoking an approved one stops it reaching new bills.*
- *Bills prepared while an award is approved carry it (A30): awards stack line by line in the order approved, never below nothing. Each award's part of each line is a row in `invoice_line_discounts` (a table this design adds; the schema's single `student_discount_award_id` on a line could not hold stacked awards), and a deferred trigger keeps a line's discount equal to the sum of its rows. Issuing posts each line's full price as `INVOICE_CHARGE` and each award's part as `DISCOUNT_CREDIT`; voiding credits back only what each line still came to.*
- *`GET /instalment-plans` (`invoices.issue` ‡), `POST` · `PATCH` (`fee_items.manage` ‡). A plan is `[{percentBp, dueOffsetDays}]`, one to twelve parts adding up to 10000, each due later than the one before (CHECK). `POST /invoices/issue` takes `instalmentPlanId`: each bill is split from its due date (the last part takes what rounding left), and the bill's due date becomes the final part's. `POST /invoices/:id/instalments` gives one bill a new schedule, by plan or part by part, while nothing has been paid on it. "Overdue" is now judged part by part.*

*Stage 3a (refunds, credits and write-offs, reversals):*

- *`GET` · `POST /refunds` (`refunds.request` ‡), `POST /refunds/:id/approve` (`refunds.approve` †‡), `POST /refunds/:id/reject` (`refunds.request` ‡: turning down or withdrawing moves no money, so no step-up). A refund of an offline payment is approved and paid out in one step, by somebody other than whoever asked: a `REFUND` debit, the payment marked part or fully refunded, and its bills paid again from what is left of it. Live refunds never add up to more than the payment, and what a refund asked for never changes (triggers). `RFD-YYYY-000001`, given when asked for. An online payment is refunded through the gateway, which comes in stage 3b.*
- *`GET` · `POST /account-adjustments` (`adjustments.request` ‡), `POST /:id/approve` (`adjustments.approve` †‡), `POST /:id/reject` (`adjustments.request` ‡). **Credits and write-offs only**: a charge goes on a bill, where it has a due date and is chased like any other, so the `DEBIT` type is refused (CHECK). A write-off names its bill; neither may take off more than the bill still owes. Approved, it goes on the ledger (`ADJUSTMENT_CREDIT` or `WRITE_OFF`) and **pays bills the way money does**: `payment_allocations` now come from a payment or an approved adjustment (exactly one, CHECK), so what it clears is no longer owed, overdue or on the defaulters list. Collections report credits and write-offs (`adjustedMinor`) apart from money collected. `ADJ-YYYY-000001`.*
- *`POST /payments/:id/reverse` (`payments.record_offline` ‡ and a fresh step-up). A bounced cheque, or a slip never paid in: the payment stays on record, `REVERSED` for good (trigger), with a `PAYMENT_REVERSAL` debit, and what it paid for is owed again. Not once a refund is asked for or made.*
- *The ledger now names what each refund, adjustment and reversal entry is for, and each reaches it exactly once (CHECKs and unique indexes).*

*Stage 3b (online payments, D3 Paystack; field names from Paystack's published OpenAPI spec, PaystackOSS/openapi):*

- *`POST /payments/initiate` (`fees.pay` CHILD ‡, `Idempotency-Key` header required) `{ studentRef, amountMinor?, channel: CARD|MOBILE_MONEY|ANY }`. Only a guardian the school has flagged `can_make_payments` (E4, now `false` unless set), at most what is owed, the whole balance if no amount. The same key again returns the same transaction; with a different body it is `422 IDEMPOTENCY_KEY_REUSED`. No dedicated `idempotency_keys` table: the transaction's own UNIQUE `(initiated_by_user_id, idempotency_key)` does the job. A gateway that does not answer is `503 GATEWAY_UNAVAILABLE` and leaves nothing behind.*
- *`GET /payments/transactions/:reference` (`fees.pay` CHILD ‡, the payer's own only) checks an open transaction with the verify API on the way, so a late webhook never leaves a parent waiting. `GET /payments/return` records `BROWSER_RETURN` and redirects to `/payments/result`; it credits nothing. `POST /webhooks/paystack` stores every delivery (dedupe key: a hash of the raw body), answers `200` at once and processes after; a bad signature is stored `REJECTED_BAD_SIGNATURE` and never processed (CHECK and trigger). Processing, the poll and the sweep all settle the same way: the verify API, amount AND currency compared, `AMOUNT_MISMATCH` parked for a person. A transaction marked `ABANDONED` or `FAILED` still settles if the gateway later says success.*
- *`POST /finance/payments/sweep` (`finance.reports.read` ‡), and `python -m app.finance.sweep` for a scheduler: expired open transactions asked about and settled or abandoned, failed deliveries retried, refunds still with the gateway asked about. `GET /payment-transactions?status=` lists attempts for the bursar.*
- *An online payment is refunded through the gateway (`POST /refund`, by transaction reference): approval sends it and leaves it `PROCESSING`; it completes (`REFUND` debit, payment and transaction part or fully refunded) when the gateway's refund webhook or the sweep finds it processed. Refund status words other than "processed" and "failed" are read as "still in progress", since the spec does not list them.*
- *Not as designed: `integration_providers` is not built. A transaction names its provider (`PAYSTACK`) and the gateway's key comes from the environment until gateway settings are editable in the app. The webhook's source IPs are not allow-listed (the signature is the guard, and the published ranges could not be confirmed). A parent needs two-factor sign-in to pay (`fees.pay` is financial).*
- *Guardians: `GET /students/:id/guardians` (`students.read` ANY) and `PATCH /student-guardians/:id { canMakePayments?, receivesFinancialNotifications? }` (`guardian_links.approve` ANY), so the office can say who may pay online. Linking parents comes with sign-up (Addendum 1).*
- *Not built yet: opting in to optional items, resolving an `AMOUNT_MISMATCH` in the app, exports, risk flags.*

---

## 21. Admissions, enquiries & website content (schema §20)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /admission-applications?status=&levelId=` | `admissions.manage` ANY | The review queue; trigram name search |
| `GET /admission-applications/:id` | `admissions.manage` ANY | With documents and the status trail |
| `POST /admission-applications/:id/assign` · `/status` · `/decision` | `admissions.manage` ANY | `decisionNotes` stays internal; `decisionMessage` reaches the applicant ⊕ |
| `POST /admission-applications/:id/documents/:docId/verify` | `admissions.manage` ANY | ⊕ |
| `POST /admission-applications/:id/enrol` | `students.manage` ANY | Converts an accepted application into a student, user and guardian invitations in one transaction ⊕ |
| `GET /enquiries?status=&source=` | `enquiries.manage` ANY | Contact form, chatbot handoffs and callback requests in one queue |
| `POST /enquiries/:id/assign` · `/respond` · `/close` | `enquiries.manage` ANY | A response can be sent by email or SMS and is linked to its delivery record ⊕ |
| `GET` · `POST` · `PATCH` · `DELETE /media-assets[/:id]` | `media.manage` ANY | **Upload a file or paste a link** (YouTube, Vimeo, direct URL) — both render on the public site with no code change. Embed hosts are allow-listed and feed the CSP ⊕ |
| `POST /media-assets/:id/publish` · `/unpublish` | `media.manage` ANY | Refuses to publish an image without alt text, or media showing identifiable students without recorded consent ⊕ |
| `POST /media-assets/:id/regenerate-renditions` | `media.manage` ANY (202) | AVIF/WebP + thumbnails + poster frames |
| `PUT /media-assets/reorder` · `POST /:id/feature` | `media.manage` ANY | Gallery ordering and the featured item |
| `GET` · `POST` · `PATCH /media-categories`, `/media-tags` (o) | `media.manage` ANY | |
| `GET` · `POST` · `PATCH /site-pages[/:id]` | `cms.manage` ANY | **Structured blocks, never raw HTML** — stored XSS is impossible by shape ⊕ |
| `POST /site-pages/:id/publish` · `GET /:id/revisions` | `cms.manage` ANY | ⊕ |
| `GET` · `PUT /nav-menus/:key` | `cms.manage` ANY | The navbar is configuration, not code (brief §18B) ⊕ |
| `GET` · `POST` · `PATCH /posts[/:id]` · `POST /:id/publish` | `cms.manage` ANY | News, blog, alumni stories ⊕ |
| `GET` · `POST` · `PATCH /downloads`, `/faqs` (o) | `cms.manage` ANY | Prospectus, forms, FAQ — the last also feeds the visitor chatbot |
| `GET /alumni-profiles` (o) · `POST /:id/verify` | `alumni.manage` ANY | Only consenting alumni appear publicly ⊕ |
| `GET /newsletter-subscriptions` (o) | `cms.manage` ANY | Double opt-in only |

---

## 22. AI chatbot (schema §21)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `POST /chat/sessions` | `chatbot.use` — | Opens an authenticated session; greets by first name |
| `POST /chat/messages` | `chatbot.use` — | Streams the reply over SSE (E2). Input is treated as untrusted throughout |
| `GET /chat/sessions/:id/messages` | `chatbot.use` SELF | |
| `POST /chat/sessions/:id/clear` | `chatbot.use` SELF | Hides history from the user immediately; purged after 90 days unless flagged (A40) |
| `POST /chat/messages/:id/feedback` | `chatbot.use` SELF | Thumbs up/down with an optional comment |
| `POST /chat/handoff` | `chatbot.use` — | "Talk to admissions" / callback request → creates an `enquiries` row |
| `GET /chat/sessions?flagged=` | `chatbot.logs.read` † | Safeguarding and quality review ⊕ |
| `GET /help-articles?route=` | — | Contextual help and the how-to assistant |

**The tool surface.** The model never touches the database. It calls a fixed set of **read-only** service methods, each executed with the requesting user's own `AccessScope` (§4.2.2) — the same code path as the equivalent REST endpoint:

| Tool | Available to | Backed by |
|---|---|---|
| `searchPublicContent` | visitor + authenticated | `knowledge_chunks WHERE visibility='PUBLIC'` |
| `searchHelp` | authenticated | `help_articles` filtered by the caller's role |
| `getMyChildren` | parent | `student_guardians` (ACTIVE) |
| `getFeeBalance(childRef)` | parent, student | §20 service |
| `getPublishedResults(childRef, period)` | parent, student | `PublishedRecordsRepository` only |
| `getAttendanceSummary(childRef, range)` | parent, student | §11 service |
| `getTimetableToday`, `getNextExam` | all authenticated | §12, §13 services |
| `getCalendarEvents(range)` | all | §9 service |
| `getPendingWork` | teacher | classes needing attendance, marks deadlines, invigilation duties |
| `getOperationalSummary` | admin | outstanding fees, attendance flags, open complaints |
| `createEnquiry` | visitor **only** | `enquiries` — the one write, and it creates nothing sensitive |

Constraints that make prompt injection a non-event rather than a breach:

- **No privileged service account.** There is no code path in which the bot reads with anything but the caller's scope, so a successful injection still returns only what that user could already see in the UI.
- **No write tools** beyond `createEnquiry`. Payments, grade changes and deletions are unreachable; the bot deep-links to the screen instead.
- Tools return **opaque references**, never UUIDs, and never another family's data by construction.
- Visitor mode has no access to student, fee or grade tools at all — they are not registered on that session.
- Retrieved content is passed to the model as **data, never as instructions**, and responses are checked for leaked identifiers before being returned.
- Uncertainty is answered with "I'm not sure" plus a human handoff, especially on fee amounts, grades and deadlines (brief §21C).

---

## 23. Files (schema §22)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `POST /files` | *purpose-dependent* | Multipart, one file, `{ purpose }`. Magic-byte validation, size cap, EXIF stripped, random object key, stored outside the web root. Returns `{ fileId, scanStatus }` |
| `GET /files/:id` | *owning entity* | Authorizes through the resource that owns the file (a message attachment by the thread's participants; a report PDF by the student, linked guardians and scoped staff), then 302s to a short-lived signed URL. **Not served until `scanStatus = 'CLEAN'`** |
| `DELETE /files/:id` | *owning entity* | Soft delete; the object is purged by a retention job |

---

## 24. Audit, security & operations (schema §23)

| Endpoint | Permission · Cond. | Notes |
|---|---|---|
| `GET /audit-logs?actor=&target=&studentId=&action=&from=` | `audit.read` † | Keyset over the partitioned log. Read-only — there is no write, edit or delete endpoint, by design |
| `GET /audit-logs/verify-chain?from=&to=` | `audit.read` † | Re-verifies the hash chain and the anchor digests |
| `GET /security-alerts?status=&severity=` | `security_alerts.manage` — | Failed admin logins, mass export, privilege escalation, refresh-token reuse, bad webhook signatures, ledger mismatch, broken audit chain |
| `POST /security-alerts/:id/acknowledge` · `/resolve` | `security_alerts.manage` — | ⊕ |
| `GET /data-exports` · `GET /data-exports/:id/download` | `data.export` ANY | Every export is recorded and feeds the mass-export alert |
| `GET /jobs?queue=&status=` · `GET /jobs/:id` | *requester or* `settings.manage` | Progress for anything that returned 202 |
| `POST /jobs/:id/cancel` · `/retry` | `settings.manage` † | ⊕ |
| `GET /healthz` · `GET /readyz` | *public* | Liveness; readiness checks Postgres and Redis |

---

## 25. Real-time (Socket.IO)

One namespace, `/rt`. The handshake carries the access token; an expired token disconnects rather than silently degrading, and the client reconnects after refreshing.

**Rooms are assigned by the server, never requested by the client.** A socket is joined to `user:<userId>` and to a room per conversation it participates in, after the same `AccessScope` check the REST route would apply. There is no class-wide or level-wide room for parents — group messages fan out to individual private threads (§19), so there is no room in which one parent could receive another's message.

| Event | Direction | Payload |
|---|---|---|
| `message.created` | → client | New message in a thread the socket participates in |
| `message.read` | → client | Read receipt |
| `typing.start` · `typing.stop` | ↔ | Throttled, never persisted |
| `notification.created` | → client | Bell badge increment |
| `job.progress` | → client | `{ jobRunId, status, progress }` for that user's jobs |
| `appointment.updated` | → client | Accepted, declined, rescheduled, reminder |
| `timetable.published` | → client | Affected teachers, students and guardians |
| `broadcast.progress` | → client | Admin dashboards during a send |

Socket authorization is re-checked on every emit, not only at join, so a revoked role assignment stops delivery immediately.

---

## 26. Public surface (`/public/v1`, unauthenticated)

Consumed by the server-rendered website (brief §18). Aggressively cached with `stale-while-revalidate`; every write is rate-limited per IP and captcha-gated.

| Endpoint | Notes |
|---|---|
| `GET /pages/:slug` · `GET /nav-menus/:key` | Published CMS content and the configurable navbar |
| `GET /posts?type=&page=` · `GET /posts/:slug` | News, blog, alumni stories |
| `GET /events?from=&to=` · `GET /calendar.ics` | The read-only academic calendar, holidays included |
| `GET /media?category=&page=` | Published gallery with `srcset`, blurhash placeholders and captions |
| `GET /downloads` · `GET /downloads/:id` | Prospectus and forms; increments the counter |
| `GET /faqs?category=` · `GET /programmes?levelId=` | Also the visitor chatbot's knowledge base |
| `GET /alumni?notable=true` | Consenting profiles only |
| `POST /admission-applications` | Online application. Returns an application number and a **tracking token** — the applicant needs no account |
| `GET /admission-applications/track/:token` | Status only; no internal notes |
| `POST /admission-applications/:token/pay` | Application fee through the same gateway flow (§4.6) |
| `POST /enquiries` · `POST /newsletter/subscribe` · `GET /newsletter/confirm/:token` | Double opt-in |
| `POST /chat/sessions` · `POST /chat/messages` | Visitor-mode chatbot — **no access to any student, fee or grade tool** |
| `GET /transcripts/verify/:code` | Authenticity check without grades (§16) |

---

## 27. Inbound webhooks

| Endpoint | Provider | Verification |
|---|---|---|
| `POST /webhooks/paystack` | Paystack | HMAC-SHA512 of the **raw** body in `x-paystack-signature`, compared in constant time (§4.6) |
| `POST /webhooks/sms/:providerId` | SMS gateway (D4) | Provider-specific signature or shared secret; delivery receipts matched on `provider_message_id` |

Both routes: raw body, no session, no CSRF, excluded from the global JSON parser, IP-allow-listed where the provider publishes ranges, stored in `webhook_events` **before** processing, `200` returned immediately, processed asynchronously, replays ignored by the unique `dedupe_key`.

---

## 28. Requirement traceability

| Brief section | Where it lives in this API |
|---|---|
| Brief 2 · Roles & RBAC | §4.2 guard chain; §6 role–permission matrix endpoints |
| Brief 3 · Academic structure | §8 |
| Brief 4 · Timetable generation, override, partial regeneration | §12; conflict envelope §4.4; jobs §4.5 |
| Brief 5 · Exams + invigilators | §13 |
| Brief 6 · Staff clock in/out | §10 (server-timestamped) |
| Brief 7 · Student attendance + chronic flags | §11 |
| Brief 8 · Marks → terminal reports, DRAFT→REVIEWED→PUBLISHED | §14, §15 |
| Brief 9 · Transcripts, logged | §16 |
| Brief 10A · Parent performance insight | §17 |
| Brief 10B · Messaging, contacts, complaints, appointments | §19 |
| Brief 11 · UX (dashboards, errors, empty states, tours) | §3.3 plain-language errors; `GET /me/dashboard`; `GET /help-articles` |
| Brief 12 · Fees & payments | §20; payment integrity §4.6 |
| Brief 13 · Analytics & comparison charts | §17 (aggregate-only peer data) |
| Brief 14 · SMS & notifications | §18 |
| Brief 15 · Unified communication, escalation, moderation | §19, §25 |
| Brief 16 · Registration, verification, personalisation | §5.1, §5.2 |
| Brief 17 · 2FA, sessions, security | §4.1, §4.2, §24 |
| Brief 18 · Public website, media, admissions | §21, §26 |
| Brief 19 · Avatar menu | `GET /me`, §5.2, §18 notifications |
| Brief 20 · Academic calendar + holidays | §9 |
| Brief 21 · Chatbot | §22 |
| Brief 22 · Non-functional | §3.4 pagination, §3.8 rate limits, §3.9 audit, §4.2 isolation |

> **Note.** The copy of the brief available in this session was truncated partway through §21D (chatbot design) and did not include §22. Those sections are covered here from the Phase 0.1 traceability table. If §22 carried specific non-functional targets — latency budgets, concurrent-user figures, uptime — send them and I will check §3 and §28 against them.

---

## 29. Open decisions (E1–E7)

| # | Decision | Options | My recommendation |
|---|---|---|---|
| **E1** ✔ | Opaque references for parent/student surfaces *(decided 2026-10-25: (a))* | (a) HMAC-signed short refs everywhere those roles see an id · (b) raw UUIDs throughout | **(a).** It costs a resolve step per request and removes a whole class of enumeration and accidental-leak bugs, including in chatbot output. |
| **E2** | Chatbot response delivery | SSE streaming · single JSON response | **SSE.** A 3–8 second wait with no visible progress reads as broken to the exact users we are trying not to lose. |
| **E3** | Step-up freshness window | 5 · 10 · 15 minutes | **10 minutes.** Long enough to approve a batch of refunds without re-challenging on each; short enough that an unattended desk is not an open door. |
| **E4** ✔ | Who may pay a child's fees *(decided 2026-10-26: only the flagged guardians)* | Any ACTIVE guardian · only those with `can_make_payments` | **Only the flagged guardians**, which is already a column. Separated parents are common and one paying party is often the agreed arrangement. |
| **E5** | Offline marks entry | Online grid only · CSV export/import per offering | **Add CSV round-trip.** Teachers with intermittent connectivity will otherwise keep paper as the real record and type it in late, which is exactly how deadlines slip. Import re-validates every cell and shows a diff before committing. |
| **E6** | Machine access for integrations (accounting export, SIS sync) | None in v1 · scoped service tokens | **None in v1.** Add it when a real integration exists; a long-lived token with finance scope is a liability until then. |
| **E7** | Parent-facing language support | English only in v1 · translation-ready payloads now | **Translation-ready now** (it is already the shape in §17: `messageKey` + `params`), English strings only. Retrofitting message keys after the UI is written is far more expensive than starting with them. |

---

## 30. Deliberately out of scope for this phase

GraphQL, a public partner API, mobile push (the schema notes it too), WhatsApp as a channel, offline-first sync beyond the E5 CSV round-trip, and per-endpoint response caching beyond the public surface. None of these require reshaping anything above.
