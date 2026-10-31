-- ─────────────────────────────────────────────────────────────────────────────
-- The academic calendar, schema §8: events (a term's dates, a mid-term break,
-- a sports day), Ghana's public holidays from rules, and the one list every
-- scheduler consults of the days with no lessons.
-- ─────────────────────────────────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "holiday_rule_type" AS ENUM ('FIXED_DATE', 'NTH_WEEKDAY_OF_MONTH', 'EASTER_OFFSET', 'ANNOUNCED');

-- CreateEnum
CREATE TYPE "weekend_substitution" AS ENUM ('NONE', 'NEXT_FREE_WEEKDAY');

-- CreateEnum
CREATE TYPE "holiday_occurrence_status" AS ENUM ('COMPUTED', 'PROVISIONAL', 'CONFIRMED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "holiday_source" AS ENUM ('RULE', 'ADMIN_DECLARED');

-- CreateEnum
CREATE TYPE "calendar_visibility" AS ENUM ('PUBLIC', 'ALL_USERS', 'STAFF_ONLY');

-- CreateEnum
CREATE TYPE "calendar_event_status" AS ENUM ('DRAFT', 'PUBLISHED', 'CANCELLED');

-- CreateTable
CREATE TABLE "calendar_event_types" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "colour_token" TEXT NOT NULL,
    "icon" TEXT NOT NULL,
    "blocks_classes" BOOLEAN NOT NULL DEFAULT false,
    "blocks_exams" BOOLEAN NOT NULL DEFAULT false,
    "default_visibility" "calendar_visibility" NOT NULL DEFAULT 'ALL_USERS',
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" SMALLINT NOT NULL DEFAULT 0,

    CONSTRAINT "calendar_event_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "event_type_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "level_id" UUID,
    "academic_year_id" UUID,
    "academic_period_id" UUID,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "all_day" BOOLEAN NOT NULL DEFAULT true,
    "start_time" TIME(0),
    "end_time" TIME(0),
    "location" TEXT,
    "visibility" "calendar_visibility" NOT NULL,
    "status" "calendar_event_status" NOT NULL DEFAULT 'DRAFT',
    "blocks_classes_override" BOOLEAN,
    "blocks_exams_override" BOOLEAN,
    "reminder_days_before" SMALLINT[] DEFAULT ARRAY[]::SMALLINT[],
    "created_by" UUID NOT NULL,
    "updated_by" UUID,
    "published_at" TIMESTAMPTZ(6),

    CONSTRAINT "calendar_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public_holiday_rules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rule_type" "holiday_rule_type" NOT NULL,
    "month" SMALLINT,
    "day" SMALLINT,
    "weekday" SMALLINT,
    "nth" SMALLINT,
    "easter_offset_days" SMALLINT,
    "weekend_substitution" "weekend_substitution" NOT NULL DEFAULT 'NONE',
    "midweek_relocation_possible" BOOLEAN NOT NULL DEFAULT false,
    "effective_from_year" SMALLINT NOT NULL,
    "effective_to_year" SMALLINT,
    "legal_reference" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "public_holiday_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public_holiday_occurrences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "rule_id" UUID,
    "year" SMALLINT NOT NULL,
    "name" TEXT NOT NULL,
    "actual_date" DATE NOT NULL,
    "observed_date" DATE NOT NULL,
    "status" "holiday_occurrence_status" NOT NULL,
    "source" "holiday_source" NOT NULL,
    "admin_modified" BOOLEAN NOT NULL DEFAULT false,
    "confirmed_by" UUID,
    "confirmed_at" TIMESTAMPTZ(6),
    "notes" TEXT,

    CONSTRAINT "public_holiday_occurrences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "calendar_event_types_code_key" ON "calendar_event_types"("code");

-- CreateIndex
CREATE INDEX "calendar_events_level_id_start_date_idx" ON "calendar_events"("level_id", "start_date");

-- CreateIndex
CREATE INDEX "calendar_events_visibility_status_start_date_idx" ON "calendar_events"("visibility", "status", "start_date");

-- CreateIndex
CREATE UNIQUE INDEX "public_holiday_rules_code_key" ON "public_holiday_rules"("code");

-- CreateIndex
CREATE INDEX "public_holiday_occurrences_observed_date_idx" ON "public_holiday_occurrences"("observed_date");

-- AddForeignKey
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_event_type_id_fkey" FOREIGN KEY ("event_type_id") REFERENCES "calendar_event_types"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_academic_year_id_fkey" FOREIGN KEY ("academic_year_id") REFERENCES "academic_years"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_academic_period_id_fkey" FOREIGN KEY ("academic_period_id") REFERENCES "academic_periods"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "public_holiday_occurrences" ADD CONSTRAINT "public_holiday_occurrences_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "public_holiday_rules"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "public_holiday_occurrences" ADD CONSTRAINT "public_holiday_occurrences_confirmed_by_fkey" FOREIGN KEY ("confirmed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ── Row Level Security, like every other table (20261024090000) ──────────────

ALTER TABLE "calendar_event_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "calendar_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_holiday_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public_holiday_occurrences" ENABLE ROW LEVEL SECURITY;

-- ═════════════════════════════════════════════════════════════════════════════
-- The rules (schema §8)
-- ═════════════════════════════════════════════════════════════════════════════

ALTER TABLE "calendar_events" ALTER COLUMN reminder_days_before SET NOT NULL;
ALTER TABLE "calendar_events" ADD CONSTRAINT calendar_events_dates_ordered CHECK (start_date <= end_date);
-- An all-day event has no times; one that is not has both, in order.
ALTER TABLE "calendar_events" ADD CONSTRAINT calendar_events_times CHECK (
  CASE WHEN all_day THEN start_time IS NULL AND end_time IS NULL
       ELSE start_time IS NOT NULL AND end_time IS NOT NULL AND start_time < end_time END
);
ALTER TABLE "calendar_events" ADD CONSTRAINT calendar_events_published_when
  CHECK (status <> 'PUBLISHED' OR published_at IS NOT NULL);
ALTER TABLE "calendar_events" ADD CONSTRAINT calendar_events_reminders
  CHECK (0 <= ALL (reminder_days_before) AND 365 >= ALL (reminder_days_before));
-- The schema's GiST index on a generated `dates` column, as an index on the
-- expression: the same searches, and no generated column for Prisma to drift on.
CREATE INDEX calendar_events_dates_idx ON "calendar_events" USING gist (daterange(start_date, end_date, '[]'));

ALTER TABLE "calendar_event_types" ADD CONSTRAINT calendar_event_types_colour
  CHECK (colour_token IN ('green', 'amber', 'blue', 'red', 'slate'));

ALTER TABLE "public_holiday_rules" ADD CONSTRAINT public_holiday_rules_ranges CHECK (
      (month IS NULL OR month BETWEEN 1 AND 12)
  AND (day IS NULL OR day BETWEEN 1 AND 31)
  AND (weekday IS NULL OR weekday BETWEEN 1 AND 7)
  AND (nth IS NULL OR nth BETWEEN 1 AND 5 OR nth = -1)
);
ALTER TABLE "public_holiday_rules" ADD CONSTRAINT public_holiday_rules_shape CHECK (
  CASE rule_type
    WHEN 'FIXED_DATE' THEN month IS NOT NULL AND day IS NOT NULL
    WHEN 'NTH_WEEKDAY_OF_MONTH' THEN month IS NOT NULL AND weekday IS NOT NULL AND nth IS NOT NULL
    WHEN 'EASTER_OFFSET' THEN easter_offset_days IS NOT NULL
    ELSE true
  END
);
ALTER TABLE "public_holiday_rules" ADD CONSTRAINT public_holiday_rules_years
  CHECK (effective_to_year IS NULL OR effective_to_year >= effective_from_year);

-- One of a rule's holidays a year. A declared one-off has no rule.
CREATE UNIQUE INDEX public_holiday_occurrences_rule_year
  ON "public_holiday_occurrences" (rule_id, year) WHERE rule_id IS NOT NULL;
ALTER TABLE "public_holiday_occurrences" ADD CONSTRAINT public_holiday_occurrences_source
  CHECK ((rule_id IS NULL) = (source = 'ADMIN_DECLARED'));
ALTER TABLE "public_holiday_occurrences" ADD CONSTRAINT public_holiday_occurrences_year
  CHECK (extract(year FROM actual_date) = year);
-- A day off moved for a weekend or by the President stays within the week.
ALTER TABLE "public_holiday_occurrences" ADD CONSTRAINT public_holiday_occurrences_observed_near
  CHECK (observed_date BETWEEN actual_date - 7 AND actual_date + 7);
ALTER TABLE "public_holiday_occurrences" ADD CONSTRAINT public_holiday_occurrences_confirmed_by_whom
  CHECK (status <> 'CONFIRMED' OR (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL));

-- ── The days with no lessons ────────────────────────────────────────────────
--
-- A plain view rather than the schema's materialized one: a school's year has
-- a dozen holidays and a few dozen events, so reading it live costs nothing,
-- and a view can never be out of date. security_invoker: it reads the tables
-- as whoever asks, so Row Level Security on them still applies.
--
-- Holidays count while COMPUTED or PROVISIONAL as well as CONFIRMED: a date
-- still to be confirmed still blocks scheduling (A43). An event blocks only
-- once published, and only whole days: a timed event never blocks.
CREATE VIEW non_instructional_days WITH (security_invoker = true) AS
  SELECT o.observed_date AS day,
         NULL::uuid AS level_id,
         true AS blocks_classes,
         true AS blocks_exams,
         o.name AS reason,
         'HOLIDAY'::text AS source
    FROM public_holiday_occurrences o
   WHERE o.status IN ('COMPUTED', 'PROVISIONAL', 'CONFIRMED')
  UNION ALL
  SELECT d::date,
         e.level_id,
         coalesce(e.blocks_classes_override, t.blocks_classes),
         coalesce(e.blocks_exams_override, t.blocks_exams),
         e.title,
         'EVENT'::text
    FROM calendar_events e
    JOIN calendar_event_types t ON t.id = e.event_type_id
   CROSS JOIN LATERAL generate_series(e.start_date, e.end_date, interval '1 day') AS d
   WHERE e.status = 'PUBLISHED'
     AND e.all_day
     AND (coalesce(e.blocks_classes_override, t.blocks_classes) OR coalesce(e.blocks_exams_override, t.blocks_exams));

-- ── Seed: the kinds of event (schema §8), and the holiday rules (Appendix A) ─

INSERT INTO "calendar_event_types"
  (code, name, colour_token, icon, blocks_classes, blocks_exams, default_visibility, is_system, sort_order, updated_at)
VALUES
  ('TERM_START', 'Term or semester starts', 'blue', 'flag', false, false, 'PUBLIC', true, 10, now()),
  ('TERM_END', 'Term or semester ends', 'blue', 'flag', false, false, 'PUBLIC', true, 20, now()),
  ('REGISTRATION', 'Registration', 'blue', 'clipboard', false, false, 'ALL_USERS', true, 30, now()),
  ('MID_TERM_BREAK', 'Mid-term break', 'amber', 'pause', true, true, 'PUBLIC', true, 40, now()),
  ('VACATION', 'Vacation', 'amber', 'sun', true, true, 'PUBLIC', true, 50, now()),
  ('EXAM_PERIOD', 'Examinations', 'red', 'pencil', true, false, 'ALL_USERS', true, 60, now()),
  ('VISITING_DAY', 'Visiting day', 'green', 'users', false, false, 'ALL_USERS', true, 70, now()),
  ('PTA_MEETING', 'PTA meeting', 'green', 'users', false, false, 'ALL_USERS', true, 80, now()),
  ('SPEECH_DAY', 'Speech and prize-giving day', 'green', 'award', false, false, 'PUBLIC', true, 90, now()),
  ('SPORTS_DAY', 'Sports day', 'green', 'trophy', false, false, 'PUBLIC', true, 100, now()),
  ('MATRICULATION', 'Matriculation', 'green', 'graduation', false, false, 'PUBLIC', true, 110, now()),
  ('ORIENTATION', 'Orientation', 'blue', 'compass', false, false, 'ALL_USERS', true, 120, now()),
  ('GRADUATION', 'Graduation', 'green', 'graduation', false, false, 'PUBLIC', true, 130, now()),
  ('INTER_SCHOOL', 'Inter-school event', 'green', 'trophy', false, false, 'ALL_USERS', true, 140, now()),
  ('IN_SERVICE_DAY', 'Staff in-service day', 'amber', 'book', true, true, 'ALL_USERS', true, 150, now()),
  ('PUBLIC_HOLIDAY', 'Public holiday', 'red', 'star', true, true, 'PUBLIC', true, 160, now()),
  ('CLOSURE', 'School closed', 'red', 'alert', true, true, 'ALL_USERS', true, 170, now()),
  ('ALUMNI_EVENT', 'Alumni event', 'slate', 'users', false, false, 'PUBLIC', true, 180, now()),
  ('OTHER', 'Other', 'slate', 'calendar', false, false, 'ALL_USERS', true, 190, now());

-- Checked against the Ministry of the Interior's 2026 list, so they take effect
-- from 2026; the law changes, and a later change is a new rule, not an edit.
INSERT INTO "public_holiday_rules"
  (code, name, rule_type, month, day, weekday, nth, easter_offset_days, weekend_substitution,
   midweek_relocation_possible, effective_from_year, effective_to_year, legal_reference, is_active, updated_at)
VALUES
  ('NEW_YEAR', 'New Year''s Day', 'FIXED_DATE', 1, 1, NULL, NULL, NULL, 'NEXT_FREE_WEEKDAY', false, 2026, NULL, NULL, true, now()),
  ('CONSTITUTION_DAY', 'Constitution Day', 'FIXED_DATE', 1, 7, NULL, NULL, NULL, 'NEXT_FREE_WEEKDAY', true, 2026, NULL, NULL, true, now()),
  ('INDEPENDENCE_DAY', 'Independence Day', 'FIXED_DATE', 3, 6, NULL, NULL, NULL, 'NEXT_FREE_WEEKDAY', true, 2026, NULL, NULL, true, now()),
  ('GOOD_FRIDAY', 'Good Friday', 'EASTER_OFFSET', NULL, NULL, NULL, NULL, -2, 'NONE', false, 2026, NULL, NULL, true, now()),
  ('EASTER_MONDAY', 'Easter Monday', 'EASTER_OFFSET', NULL, NULL, NULL, NULL, 1, 'NONE', false, 2026, NULL, NULL, true, now()),
  ('MAY_DAY', 'May Day', 'FIXED_DATE', 5, 1, NULL, NULL, NULL, 'NEXT_FREE_WEEKDAY', true, 2026, NULL, NULL, true, now()),
  ('EID_AL_FITR', 'Eid al-Fitr', 'ANNOUNCED', NULL, NULL, NULL, NULL, NULL, 'NONE', false, 2026, NULL, NULL, true, now()),
  ('SHAQQ_DAY', 'Shaqq Day', 'ANNOUNCED', NULL, NULL, NULL, NULL, NULL, 'NONE', false, 2026, NULL, 'Public Holidays (Amendment) Act, 2025', true, now()),
  ('EID_AL_ADHA', 'Eid al-Adha', 'ANNOUNCED', NULL, NULL, NULL, NULL, NULL, 'NONE', false, 2026, NULL, NULL, true, now()),
  ('REPUBLIC_DAY', 'Republic Day', 'FIXED_DATE', 7, 1, NULL, NULL, NULL, 'NEXT_FREE_WEEKDAY', true, 2026, NULL, 'Public Holidays (Amendment) Act, 2025', true, now()),
  ('FOUNDERS_DAY', 'Founder''s Day', 'FIXED_DATE', 9, 21, NULL, NULL, NULL, 'NEXT_FREE_WEEKDAY', true, 2026, NULL, 'Public Holidays (Amendment) Act, 2025', true, now()),
  ('FARMERS_DAY', 'Farmers'' Day', 'NTH_WEEKDAY_OF_MONTH', 12, NULL, 5, 1, NULL, 'NONE', false, 2026, NULL, NULL, true, now()),
  ('CHRISTMAS', 'Christmas Day', 'FIXED_DATE', 12, 25, NULL, NULL, NULL, 'NEXT_FREE_WEEKDAY', false, 2026, NULL, NULL, true, now()),
  ('BOXING_DAY', 'Boxing Day', 'FIXED_DATE', 12, 26, NULL, NULL, NULL, 'NEXT_FREE_WEEKDAY', false, 2026, NULL, NULL, true, now()),
  -- Repealed in 2025; kept, and inactive, so the rule's history is on record.
  ('FOUNDERS_DAY_4AUG', 'Founders'' Day (4 August)', 'FIXED_DATE', 8, 4, NULL, NULL, NULL, 'NONE', false, 2019, 2024, 'Repealed by the Public Holidays (Amendment) Act, 2025', false, now());
