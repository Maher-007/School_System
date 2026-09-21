# 03 · Revised database schema — Addendum 1

**Phase 0.1 deliverable. This is a design document, not code. No migration has been written.**

Written for: the project owner, to review and approve before Phase 0.2.

This document lists every table, column, enum and constraint that Addendum 1
**adds or changes**. It does not restate the 172 tables in
[01-database-schema.md](01-database-schema.md), which remain as specified
except where named below.

---

## 0. Where the existing build actually stands

Addendum 1 restates the implementation plan from Phase 0. A good deal of
Phase 1 already exists, and some of it will need revising to match this
addendum. Stating that plainly now so the plan is built on what is true:

| Addendum phase | Status today |
|---|---|
| 1.1 Foundation | **Partly.** Monorepo, docker-compose (Postgres, Redis), migrations, env config all exist. **Missing:** CI, email catcher, sandbox SMS sender, and the one-time setup page and token. |
| 1.2 Identity & access | **Partly.** Login, JWT with refresh rotation, sessions, permission matrix with scopes, step-up, and the RBAC guard exist and are tested. **Missing:** every sign-up path, verification, invitations in use, activation/link-code redemption, link requests, approval queue, 2FA enrolment, password reset, role-context and level-context switching, audit logging. |
| 1.3 Levels & academic structure | **Partly.** Levels, years, periods, classes, courses, offerings, enrolment exist. **Missing:** per-level configuration (labels, branding), level-scoped admin management, bulk CSV import. |
| 1.4 Calendar | Not started. |
| 1.5 Staff attendance | Not started. |
| 1.6 Student attendance | **Done** (registers, ASSIGNED scoping, tested). Not yet ported to FastAPI. |
| 1.7 Timetable | Not started. |
| 1.8 Exams | Not started. |
| 1.9 Marks entry | **Done** and tested. Not yet ported to FastAPI. |
| 1.10 Reports | **Done** and tested. Not yet ported to FastAPI. |
| 1.11–1.17 | Not started. |

There is also a **runtime migration in flight**: the backend is being ported
from NestJS to FastAPI at your request. Auth, `/me`, academic structure and
the operational endpoints are ported; attendance, marks and reports still run
on the Node service. Both share one database. The addendum's plan assumes one
backend, so **the port should finish before Phase 1 resumes**, or the
remaining modules will be written twice.

---

## 1. Enum changes

### 1.1 `user_status` — CHANGED

Current: `INVITED`, `PENDING_VERIFICATION`, `ACTIVE`, `SUSPENDED`, `DEACTIVATED`

Addendum B.6 requires a state between *verified* and *active*, and a terminal
*rejected* state. Two values are added:

| Value | Meaning |
|---|---|
| `PENDING_APPROVAL` | Contact verified, but the role still needs an approver. Can log in; sees only the status page. |
| `REJECTED` | An approver refused the request. Terminal; the person may appeal out of band. |

**Why a distinct `PENDING_APPROVAL` rather than reusing `PENDING_VERIFICATION`:**
the two differ in what the user can do about it. Verification is theirs to
complete; approval is not. A single state would leave a teacher looking for a
message that never arrives.

Ordering note: Postgres enum values are ordered by creation. The new values
must be added with `BEFORE`/`AFTER` so `status` comparisons and any future
ordered reads stay sensible.

### 1.2 `scope_type` — CHANGED

Current: `INSTITUTION`, `LEVEL`, `FACULTY`, `DEPARTMENT`, `CLASS_GROUP`

01-database-schema.md §5 specified `PROGRAMME` as well, and it was never
created. **This is an existing defect, not a new requirement** — the Python
port's enum lists `PROGRAMME`, so any assignment using it would fail at
runtime today. Add it to the database, or remove it from the code. Recommend
adding: addendum C.2 scopes admins to "levels and/or departments", and a
University registry scoped to a programme is the obvious next case.

### 1.3 `link_code_purpose` — CHANGED

Current: `GUARDIAN_LINK`, `STUDENT_ACTIVATION`

Add `STAFF_ACTIVATION` — addendum B.4 allows a teacher to self sign up with a
staff number, and C.2 has admins issuing codes to staff as well as students.

### 1.4 New enums

| Enum | Values | For |
|---|---|---|
| `access_request_type` | `TEACHER_SELF_SIGNUP`, `ADMIN_ACCESS`, `SUPERADMIN_INVITE`, `PARENT_CHILD_LINK` | What is being asked for (§4.1) |
| `access_request_status` | `PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`, `EXPIRED` | Where the request is (§4.1) |
| `setup_token_status` | `UNUSED`, `USED`, `EXPIRED`, `REVOKED` | The one-time first-superadmin token (§4.2) |
| `consent_scope` | `ACADEMIC`, `ATTENDANCE`, `FINANCIAL`, `ALL` | What an adult student consents to share (§4.4) |
| `consent_state` | `GRANTED`, `WITHHELD`, `WITHDRAWN` | Adult-student consent (§4.4) |

---

## 2. Changed tables

### 2.1 `levels` — per-level identity and terminology

Addendum A.2 requires each level to carry its own display name, accent
colour, crest, entry slug and **terminology**, all editable by an admin, with
"no level-specific strings hardcoded in components".

**New columns on `levels`:**

| Column | Type | Notes |
|---|---|---|
| `display_name` | text | What the level is called on screen. `name` stays the internal name. |
| `slug` | text | UNIQUE · the entry link: `/jhs`, `/shs`, `/university`. Lower-case, URL-safe, by CHECK. |
| `accent_color` | text | null · a design-token value, `#RRGGBB` by CHECK. Not a free-form style. |
| `crest_file_id` | uuid | null → `files` (§22, not yet built) |
| `tagline` | text | null · shown on that level's login page |
| `is_public` | boolean | DEFAULT true · whether the level appears on the public site |

**Why `slug` is on `levels` and not a separate routing table:** there is
exactly one entry link per level and it is part of the level's identity. A
join table would allow two levels to claim `/shs`, which is the only thing
worth preventing here, and a UNIQUE column prevents it more cheaply.

### 2.2 `user_invitations` — two-person approval for superadmins

Addendum B.5 requires that a superadmin invitation "takes effect only after a
SECOND superadmin approves it".

**New columns:**

| Column | Type | Notes |
|---|---|---|
| `requires_second_approval` | boolean | DEFAULT false · set true when `role_id` is a superadmin role |
| `seconded_by` | uuid | null → users · the second approver |
| `seconded_at` | timestamptz | null |
| `rejected_by` | uuid | null → users |
| `rejected_at` | timestamptz | null |
| `reject_reason` | text | null |

**Constraints:**

- CHECK `(seconded_by IS NULL OR seconded_by <> invited_by)` — the two-person
  rule, in the database. An invitation approved by its own author is not a
  second pair of eyes, and this is exactly the check that gets "temporarily"
  removed under time pressure if it lives only in application code.
- CHECK `(NOT requires_second_approval OR accepted_at IS NULL OR seconded_at IS NOT NULL)`
  — a superadmin invitation cannot be accepted before it is seconded.
- Trigger: `requires_second_approval` is **set by the database** from the
  invited role's `base_role`, not accepted from the caller. Addendum B.8 says
  the API must ignore role fields sent by a client; this makes it structural.

### 2.3 `auth_sessions` — active level

Addendum A.2 and B.7: users switch level without logging out, and the choice
is remembered.

| Column | Type | Notes |
|---|---|---|
| `active_level_id` | uuid | null → levels · null means "All levels" (superadmin only) |

**Why on the session rather than on `users`:** a person may legitimately have
one browser on the JHS workspace and another on the University one. Storing
it per user would make the two fight. This mirrors `active_role_assignment_id`,
which is already on the session for the same reason.

**Trigger:** the chosen level must be one the session's user can actually
reach — otherwise switching level would be a privilege escalation with a
friendly name. Reachability is defined in §5.2.

### 2.4 `student_guardians` — consent for adult students

Addendum C.5 and Ghana's Data Protection Act 843: a parent's access to a
student aged 18+ needs that student's consent by default.

| Column | Type | Notes |
|---|---|---|
| `consent_state` | consent_state | null · null means "not applicable" (child under 18) |
| `consent_scope` | consent_scope | null · what was consented to |
| `consent_recorded_at` | timestamptz | null |
| `consent_withdrawn_at` | timestamptz | null |

**Why on the link and not on the student:** consent is given to a *particular*
guardian. A student may be content for a sponsor to see fees but not results,
or may withdraw consent from one parent and not another.

**This does not gate access on its own.** §5.3 specifies the trigger and the
institution-level override, because "unless the institution configures
otherwise" is in the addendum and must be representable.

### 2.5 `roles` — level scoping of custom roles

The four seeded custom roles (C.7) are admin- or teacher-based and must not
be grantable outside their base role's limits.

| Column | Type | Notes |
|---|---|---|
| `is_custom` | boolean | DEFAULT false · seeded custom roles set this true |
| `derived_from_base_role` | base_role | null · what the role is "based on" (C.7) |

The existing `allowed_scope_types` array already constrains where a role may
be assigned; no change needed there.

---

## 3. New tables — sign-up, approval and setup

### 3.1 `access_requests`

The single queue behind addendum B.2, B.4, B.5 and B.6. A teacher self
sign-up, an admin-access request from a profile, and a parent's child-link
request are the same shape: *somebody is asking for something, and somebody
with authority decides*.

| Column | Type | Constraints / notes |
|---|---|---|
| **std** | | |
| request_type | access_request_type | |
| requester_user_id | uuid | → users |
| status | access_request_status | DEFAULT `PENDING` |
| **What is being asked for** | | |
| requested_role_id | uuid | null → roles · null for a child link |
| requested_scope_type | scope_type | null |
| requested_scope_id | uuid | null |
| requested_level_ids | uuid[] | null · a teacher may name several levels (B.4) |
| **Evidence the requester supplied** | | |
| submitted_staff_number | text | null |
| submitted_department_id | uuid | null → departments |
| submitted_note | text | null · free text, shown to the approver |
| evidence_file_id | uuid | null → files |
| **Resolution** | | |
| resolved_staff_user_id | uuid | null → users · the record it attached to |
| reviewed_by | uuid | null → users |
| reviewed_at | timestamptz | null |
| review_note | text | null · REQUIRED on rejection, by CHECK |
| granted_assignment_id | uuid | null → user_role_assignments |
| expires_at | timestamptz | null · a stale request is closed, not left open |

**Constraints:**

- CHECK `(status <> 'REJECTED' OR review_note IS NOT NULL)` — a rejection must
  say why. The applicant is notified (B.6) and "no" without a reason is not an
  answer they can act on.
- CHECK `(status NOT IN ('APPROVED','REJECTED') OR reviewed_by IS NOT NULL)`
- CHECK `(reviewed_by IS NULL OR reviewed_by <> requester_user_id)` — **nobody
  approves their own request.** This is the single most important line in this
  document: without it, addendum B.8's "the role chosen at sign-up is only a
  REQUEST" is unenforced, and self-escalation is one crafted payload away.
- Partial UNIQUE `(requester_user_id, request_type) WHERE status = 'PENDING'`
  — one open request of each kind per person, so the approval queue cannot be
  flooded by one applicant.
- Index `(status, request_type, created_at)` — the approval queue's own query,
  which addendum B.6 says must show age and filter by role and level.

**Note on `guardian_link_requests`:** it already exists and does exactly this
for the parent case, with the child-specific evidence fields. **Recommend
keeping it separate** rather than folding it in: its evidence columns
(admission number, child's first name, date of birth) have nothing to do with
a staff request, and merging them would produce a table where half the columns
are always null. The approval queue reads both through a view,
`v_pending_approvals`, defined in §6.

### 3.2 `setup_tokens`

Addendum B.5: the first superadmin is created once, through a one-time page
protected by a single-use token from the environment or CLI.

| Column | Type | Constraints / notes |
|---|---|---|
| **std** | | |
| token_hash | bytea | UNIQUE · SHA-256. The plaintext is printed once by the CLI and never stored. |
| status | setup_token_status | DEFAULT `UNUSED` |
| expires_at | timestamptz | short — hours, not days |
| used_at | timestamptz | null |
| used_by_user_id | uuid | null → users |
| created_ip | inet | null |
| used_ip | inet | null |

**Constraints:**

- Partial UNIQUE `(status) WHERE status = 'UNUSED'` — **at most one unused
  setup token exists at any time.** Two valid tokens means two people can each
  believe they are creating the first superadmin.
- Trigger: refuse to issue a token at all when an active superadmin already
  exists. The setup page is for an empty installation; after that, B.5's
  invitation-plus-second-approval path is the only way in. Without this the
  token is a permanent back door.
- Append-only: `used_at`, `used_by_user_id` and `used_ip` may be set once and
  never cleared.

### 3.3 `signup_attempts`

Addendum B.1 requires bot protection and rate limits per IP, phone and email
on the public form, and B.8 requires rate limits and lockout on repeated
guesses of admission numbers, staff numbers and codes.

`login_attempts` already exists and is append-only, but it records
*authentication*, not *registration*. Mixing them would make the lockout
back-off on one affect the other.

| Column | Type | Constraints / notes |
|---|---|---|
| **std-append** | | |
| kind | text | `SIGNUP`, `CODE_REDEMPTION`, `LINK_REQUEST` |
| identifier_hash | bytea | peppered HMAC — the table must not become a list of phone numbers people tried |
| ip | inet | |
| user_agent | text | null |
| outcome | text | `ACCEPTED`, `REJECTED`, `RATE_LIMITED`, `DUPLICATE` |
| detail | text | null · never the value that was guessed |

Append-only by trigger, and indexed `(identifier_hash, created_at)` and
`(ip, created_at)` — the two questions a rate limiter asks.

### 3.4 `level_labels`

Addendum A.2: terminology per level, editable by admins, no level-specific
strings in components.

| Column | Type | Constraints / notes |
|---|---|---|
| **std** | | |
| level_id | uuid | → levels |
| key | text | e.g. `period.singular`, `class.singular`, `class_teacher.title`, `report.title` |
| value | text | e.g. `Term` / `Semester`, `Class` / `Cohort` |
| locale | text | DEFAULT `en-GH` · addendum C.6 mentions language |

- UNIQUE `(level_id, key, locale)`
- A seeded default set per level; a missing key falls back to a built-in
  default rather than rendering blank.

**Why a table rather than a JSONB column on `levels`:** admins edit these one
at a time, and a per-key row gives per-key audit history. A JSONB blob would
record "the labels changed" without saying which.

### 3.5 `level_access` — *proposed, needs your decision*

Addendum A.4: "Admins are scoped to one or more levels". Today, one
`user_role_assignments` row carries one `scope_type` + `scope_id`, so a
two-level admin needs **two assignment rows**.

Two options:

1. **Multiple assignments (no new table).** An SHS+University admin has two
   rows. Simple; already supported. The cost: "which levels can this person
   reach" becomes a query over assignments, and the level switcher and every
   scoped list must union them.
2. **`level_access` join table.** One assignment, many levels.

**Recommendation: option 1, no new table.** The union query is one indexed
read, the existing revocation machinery works per level (you can remove SHS
without touching University), and a second mechanism for the same idea is how
the two drift apart. Flagged because it is a structural choice and yours to
make.

---

## 4. New tables — level context and consent

### 4.1 `institution_settings` additions

The `settings` table already exists (§7). Addendum C.5 needs one
institution-wide switch, stored there rather than as a new table:

| Key | Type | Default | Meaning |
|---|---|---|---|
| `privacy.adult_student_consent_required` | boolean | `true` | Whether a parent's access to an 18+ student requires that student's consent |
| `privacy.adult_age_years` | integer | `18` | Configurable; the Act says 18, the code should not |

---

## 5. Constraints and triggers that carry real weight

These are the ones where the application layer is not enough, restated
together because they are the answer to Phase 2's abuse report.

### 5.1 Nobody approves their own request

`CHECK (reviewed_by <> requester_user_id)` on `access_requests`, and
`CHECK (seconded_by <> invited_by)` on `user_invitations`.

Addendum B.8 is a rule about *authority*, and authority checks written only in
handlers get bypassed by the next handler somebody adds.

### 5.2 A session's active level must be reachable

Trigger on `auth_sessions`: `active_level_id` must be null, or a level the
user can reach — meaning they hold an INSTITUTION-scoped role, or a
LEVEL-scoped assignment for it, or are a student enrolled at it, or a staff
member assigned to it, or a guardian of a child at it.

Without this, "switch level" is an unauthenticated level grant with a
friendly name, and it is exactly the sort of endpoint that gets written
trusting its input.

### 5.3 Adult-student consent gate

Trigger on the guardian read path is **not** possible — reads are not
triggerable. This one is enforced in the query layer, and the schema's job is
to make the state unambiguous:

- CHECK `(consent_state IS NULL) = (consent_recorded_at IS NULL)`
- CHECK `(consent_withdrawn_at IS NULL OR consent_state = 'WITHDRAWN')`

The authorization layer resolves `linked_student_ids` (already the single
source for LINKED_CHILD scope) and must exclude a link where the student is
an adult, the institution requires consent, and `consent_state` is not
`GRANTED`. **This is a change to one existing function**, which is why the
LINKED_CHILD design was worth having.

### 5.4 Level isolation

Addendum A.4 requires integration tests proving a level-scoped admin cannot
reach another level's data "through any endpoint, including list, search,
export and the chatbot".

**No new constraint** — this is the `AccessScope` contract doing its job, with
`scope_type = LEVEL` and `scope_id` folded into every query. What it needs is
a new scope narrowing helper alongside `student_id_filter()`, and the tests.
Flagged here because it is the largest single piece of test work in Phase 1.

### 5.5 Every code is single-use, expiring and hashed

Already true for `link_codes` and `verification_codes`. Extended to
`setup_tokens` and to `user_invitations` (which already has `token_hash`).
Addendum B.8 makes this explicit; no schema change beyond the new table.

---

## 6. New view

### `v_pending_approvals`

The approval queue (B.6) spans `access_requests` and
`guardian_link_requests`. A view unions them into one shape — request id,
type, applicant, level, age, evidence summary — so the queue is one indexed
read rather than two lists stitched together in the client.

Columns: `request_id`, `source_table`, `request_type`, `requester_user_id`,
`requester_name`, `level_id`, `status`, `created_at`, `age_days`,
`summary`.

---

## 7. Seed data changes

### 7.1 Custom roles (C.7)

Four roles, seeded as `is_custom = true` so a superadmin can edit or remove
them:

| Role key | Based on | Scope | Gets |
|---|---|---|---|
| `BURSAR` | ADMIN | LEVEL or INSTITUTION | the finance permissions in C.2 |
| `ADMISSIONS_OFFICER` | ADMIN | LEVEL | applications and enquiries |
| `EXAMS_OFFICER` | ADMIN | LEVEL | exam scheduling and invigilation |
| `HEAD_OF_DEPARTMENT` | TEACHER | DEPARTMENT | department results, marks progress, sign-off |

### 7.2 New permissions

The catalogue holds 98 codes today. Addendum C requires roughly **14 more**,
listed here so Phase 0.3 can seed the matrix:

| Code | Module | Base roles | Notes |
|---|---|---|---|
| `signups.approve` | access | ADMINS | approve/reject teacher, student, parent requests |
| `signups.read` | access | ADMINS | the approval queue |
| `invitations.send` | access | ADMINS | invite teachers |
| `admins.invite` | access | SUPERADMIN | step-up |
| `superadmins.invite` | access | SUPERADMIN | step-up; needs a second approver |
| `superadmins.second` | access | SUPERADMIN | step-up; the two-person rule |
| `levels.manage` | academic | SUPERADMIN | create/configure levels, labels, branding |
| `level_labels.manage` | academic | ADMINS | terminology, in scope |
| `bulk_import.run` | access | ADMINS | CSV import of students/guardians/staff |
| `codes.issue` | access | ADMINS | activation and link codes |
| `mfa.reset_other` | access | ADMINS | step-up; reset a user's 2FA |
| `consent.manage_own` | students | STUDENT | an adult student granting/withdrawing |
| `level_context.switch` | access | EVERYONE | switching workspace |
| `role_context.switch` | access | EVERYONE | switching role |

### 7.3 Seed data must cover all three levels

Addendum Phase 1 requires "realistic seed data covering all three levels".
Today's seed covers the permission matrix only; the demo data script covers
one JHS. This needs rewriting to seed JHS (3 terms), SHS (3 terms) and
University (2 semesters), with the cross-level people from A.3.

---

## 8. What this addendum does NOT change

Stated so the scope of the migration is clear:

- The 172 tables of §8–§23 (calendar, timetable, exams, assessment, reports,
  transcripts, analytics, notifications, messaging, fees, admissions,
  chatbot, files, audit) are **unchanged in shape**. They already carry
  `level_id` or reach it through a composite key, so level isolation is a
  query concern, not a schema one.
- The composite-foreign-key design carrying `period_type` down from `levels`
  (§3.1) is **unchanged and now load-bearing for the addendum**: it is what
  makes "one platform, three levels" work without separate code paths.
- `AccessScope` and the permission matrix are **unchanged in mechanism**.
  Level scoping is `scope_type = LEVEL`, which already exists.

---

## 9. Assumptions — I need your decisions (Addendum E.2)

I have made no code changes pending these. Where I have a recommendation it is
marked, but each is yours.

| # | Question | My recommendation | Why it matters |
|---|---|---|---|
| 1 | **Who approves teacher, student and parent requests in each level?** Any admin scoped to that level, or a named approver? | Any admin with `signups.approve` in that level. Named approvers become a bottleneck when one person is on leave. | Determines whether `access_requests` needs an `assigned_approver_id`. |
| 2 | **Do JHS pupils sign up themselves, or only with a school-issued activation code?** | **Code only.** A JHS pupil is a minor; open sign-up with an admission number makes the admission number the credential. | If open sign-up is allowed, `signup_attempts` needs much tighter limits and the admission number becomes a secret. |
| 3 | **Parental access to adult (18+) University students** — consent required by default? | Consent required, institution-configurable, as drafted in §2.4. Act 843 makes this the safe default. | Changes whether §5.3's gate ships in v1 or is deferred. |
| 4 | **University course self-registration, and students paying their own fees** | Both **off** by default, switchable per level in `settings`. | Self-registration needs a registration window, credit limits and advisor approval — a module, not a flag. Confirm before Phase 0.2 sizes it. |
| 5 | **May teachers ever see parents' phone numbers?** | **No by default**, contact through in-app messaging, exactly as C.3 flags. `staff_contact_visibility` already governs the reverse direction. | If yes, a `guardian_contact_visibility` table is needed and the messaging module shrinks. |
| 6 | **Default labels and branding for each level** | JHS/SHS: Term, Class, Form master/mistress, Terminal report. University: Semester, Programme/Cohort, Academic advisor, Semester results. Accent colours to be chosen with the design system in Phase 3.1. | Seeds `level_labels`. Cheap to change later; needed to seed at all. |
| 7 | **The four seeded custom roles** — right set, right names? | As listed in §7.1. "Bursar" and "Accounts" are both in the addendum; I have used `BURSAR` as the key with "Bursar / Accounts" as the display name. | Seeded as data, so this is a naming decision, not an architectural one. |

### Two further decisions this document surfaced

| # | Question | My recommendation |
|---|---|---|
| 8 | **Multi-level admins: two assignment rows, or a `level_access` table?** (§3.5) | Two rows. No new table. |
| 9 | **`PROGRAMME` scope type** — add to the database, or remove from the code? (§1.2) | Add. It was specified in 01-database-schema.md §5 and never created; the Python enum already assumes it exists, so today it is a latent runtime error. |

---

## 10. Migration sequencing, when approved

Not written yet. The order it would take:

1. Enum additions (`user_status`, `scope_type`, `link_code_purpose`) — additive, no rewrite.
2. New enums.
3. New columns on `levels`, `user_invitations`, `auth_sessions`, `student_guardians`, `roles` — all nullable or defaulted, so no table rewrite.
4. New tables: `access_requests`, `setup_tokens`, `signup_attempts`, `level_labels`.
5. Constraints and triggers.
6. `v_pending_approvals`.
7. Seed: custom roles, 14 permissions, level labels, three-level demo data.

Steps 1–4 are online-safe. Step 5 adds triggers that reject writes the
current code does not make, so it is safe to apply before the code that
depends on it.

---

## Gate

**Phase 0.1 ends here.** Nothing above has been implemented.

To proceed to Phase 0.2 (API surface) I need:

1. Approval of this schema, or the changes you want.
2. Answers to the nine questions in §9 — at minimum 1, 2, 3 and 5, which change the shape of the tables rather than just their seed data.
3. A decision on the FastAPI port (§0): finish it first, or continue Phase 1 on Node and port later. **Recommend finishing the port first** — three modules remain, and writing 1.4–1.17 twice would cost far more.
