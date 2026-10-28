-- ─────────────────────────────────────────────────────────────────────────────
-- Class timetable, stage T1 of schema §11: rooms, bell schedules, teachers'
-- own constraints, the working timetable, and the bookings that make a double
-- booking impossible. Generation comes in T2; dated lessons in T3.
-- ─────────────────────────────────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "bell_slot_type" AS ENUM ('TEACHING', 'BREAK', 'ASSEMBLY', 'LUNCH', 'OTHER');

-- CreateEnum
CREATE TYPE "timetable_status" AS ENUM ('DRAFT', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "entry_source" AS ENUM ('GENERATED', 'MANUAL');

-- CreateEnum
CREATE TYPE "availability_kind" AS ENUM ('UNAVAILABLE', 'PREFER_NOT');

-- AlterTable
ALTER TABLE "course_offerings" ADD COLUMN     "option_block_code" TEXT,
ADD COLUMN     "preferred_room_id" UUID,
ADD COLUMN     "required_room_type" "room_type";

-- CreateTable
CREATE TABLE "rooms" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "building" TEXT,
    "room_type" "room_type" NOT NULL,
    "capacity" INTEGER NOT NULL,
    "exam_capacity" INTEGER,
    "is_shared_space" BOOLEAN NOT NULL DEFAULT false,
    "restricted_level_id" UUID,
    "features" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_offering_audiences" (
    "course_offering_id" UUID NOT NULL,
    "class_group_id" UUID NOT NULL,

    CONSTRAINT "course_offering_audiences_pkey" PRIMARY KEY ("course_offering_id","class_group_id")
);

-- CreateTable
CREATE TABLE "bell_schedules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "level_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "effective_from" DATE,
    "effective_to" DATE,

    CONSTRAINT "bell_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bell_schedule_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "bell_schedule_id" UUID NOT NULL,
    "day_of_week" SMALLINT NOT NULL,
    "slot_index" SMALLINT NOT NULL,
    "start_time" TIME(0) NOT NULL,
    "end_time" TIME(0) NOT NULL,
    "slot_type" "bell_slot_type" NOT NULL,
    "label" TEXT,

    CONSTRAINT "bell_schedule_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teacher_unavailability" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "teacher_user_id" UUID NOT NULL,
    "academic_period_id" UUID,
    "day_of_week" SMALLINT NOT NULL,
    "start_time" TIME(0) NOT NULL,
    "end_time" TIME(0) NOT NULL,
    "kind" "availability_kind" NOT NULL,
    "reason" TEXT,

    CONSTRAINT "teacher_unavailability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timetables" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "academic_period_id" UUID NOT NULL,
    "bell_schedule_id" UUID NOT NULL,
    "status" "timetable_status" NOT NULL DEFAULT 'DRAFT',
    "current_version" INTEGER NOT NULL DEFAULT 0,
    "has_unpublished_changes" BOOLEAN NOT NULL DEFAULT false,
    "last_validated_at" TIMESTAMPTZ(6),
    "published_at" TIMESTAMPTZ(6),
    "published_by" UUID,

    CONSTRAINT "timetables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timetable_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "timetable_id" UUID NOT NULL,
    "course_offering_id" UUID NOT NULL,
    "day_of_week" SMALLINT NOT NULL,
    "start_time" TIME(0) NOT NULL,
    "end_time" TIME(0) NOT NULL,
    "week_minutes" int4range,
    "bell_slot_id" UUID,
    "room_id" UUID,
    "valid_from" DATE,
    "valid_to" DATE,
    "is_locked" BOOLEAN NOT NULL DEFAULT false,
    "source" "entry_source" NOT NULL,
    "generation_run_id" UUID,
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "updated_by" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "timetable_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timetable_resource_bookings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "timetable_entry_id" UUID NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" UUID NOT NULL,
    "week_minutes" int4range NOT NULL,
    "effective_dates" daterange NOT NULL,
    "parallel_key" UUID NOT NULL,

    CONSTRAINT "timetable_resource_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timetable_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "timetable_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "change_summary" TEXT,
    "pdf_file_id" UUID,
    "published_by" UUID NOT NULL,

    CONSTRAINT "timetable_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rooms_code_key" ON "rooms"("code");

-- CreateIndex
CREATE INDEX "course_offering_audiences_class_group_id_idx" ON "course_offering_audiences"("class_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "bell_schedule_slots_bell_schedule_id_day_of_week_slot_index_key" ON "bell_schedule_slots"("bell_schedule_id", "day_of_week", "slot_index");

-- CreateIndex
CREATE INDEX "teacher_unavailability_teacher_user_id_day_of_week_idx" ON "teacher_unavailability"("teacher_user_id", "day_of_week");

-- CreateIndex
CREATE UNIQUE INDEX "timetables_academic_period_id_key" ON "timetables"("academic_period_id");

-- CreateIndex
CREATE INDEX "timetable_entries_timetable_id_day_of_week_start_time_idx" ON "timetable_entries"("timetable_id", "day_of_week", "start_time");

-- CreateIndex
CREATE INDEX "timetable_entries_course_offering_id_idx" ON "timetable_entries"("course_offering_id");

-- CreateIndex
CREATE INDEX "timetable_resource_bookings_resource_type_resource_id_idx" ON "timetable_resource_bookings"("resource_type", "resource_id");

-- CreateIndex
CREATE UNIQUE INDEX "timetable_resource_bookings_timetable_entry_id_resource_typ_key" ON "timetable_resource_bookings"("timetable_entry_id", "resource_type", "resource_id");

-- CreateIndex
CREATE UNIQUE INDEX "timetable_versions_timetable_id_version_key" ON "timetable_versions"("timetable_id", "version");

-- AddForeignKey
ALTER TABLE "course_offerings" ADD CONSTRAINT "course_offerings_preferred_room_id_fkey" FOREIGN KEY ("preferred_room_id") REFERENCES "rooms"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_restricted_level_id_fkey" FOREIGN KEY ("restricted_level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_offering_audiences" ADD CONSTRAINT "course_offering_audiences_course_offering_id_fkey" FOREIGN KEY ("course_offering_id") REFERENCES "course_offerings"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_offering_audiences" ADD CONSTRAINT "course_offering_audiences_class_group_id_fkey" FOREIGN KEY ("class_group_id") REFERENCES "class_groups"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bell_schedules" ADD CONSTRAINT "bell_schedules_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bell_schedule_slots" ADD CONSTRAINT "bell_schedule_slots_bell_schedule_id_fkey" FOREIGN KEY ("bell_schedule_id") REFERENCES "bell_schedules"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "teacher_unavailability" ADD CONSTRAINT "teacher_unavailability_teacher_user_id_fkey" FOREIGN KEY ("teacher_user_id") REFERENCES "staff_profiles"("user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "teacher_unavailability" ADD CONSTRAINT "teacher_unavailability_academic_period_id_fkey" FOREIGN KEY ("academic_period_id") REFERENCES "academic_periods"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetables" ADD CONSTRAINT "timetables_academic_period_id_fkey" FOREIGN KEY ("academic_period_id") REFERENCES "academic_periods"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetables" ADD CONSTRAINT "timetables_bell_schedule_id_fkey" FOREIGN KEY ("bell_schedule_id") REFERENCES "bell_schedules"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetables" ADD CONSTRAINT "timetables_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_timetable_id_fkey" FOREIGN KEY ("timetable_id") REFERENCES "timetables"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_course_offering_id_fkey" FOREIGN KEY ("course_offering_id") REFERENCES "course_offerings"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_bell_slot_id_fkey" FOREIGN KEY ("bell_slot_id") REFERENCES "bell_schedule_slots"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_resource_bookings" ADD CONSTRAINT "timetable_resource_bookings_timetable_entry_id_fkey" FOREIGN KEY ("timetable_entry_id") REFERENCES "timetable_entries"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_versions" ADD CONSTRAINT "timetable_versions_timetable_id_fkey" FOREIGN KEY ("timetable_id") REFERENCES "timetables"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_versions" ADD CONSTRAINT "timetable_versions_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ── Row Level Security, like every other table (20261024090000) ──────────────

ALTER TABLE "rooms" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "course_offering_audiences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bell_schedules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bell_schedule_slots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "teacher_unavailability" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "timetables" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "timetable_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "timetable_resource_bookings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "timetable_versions" ENABLE ROW LEVEL SECURITY;

-- ═════════════════════════════════════════════════════════════════════════════
-- The rules the tables above must keep (schema §11, §3.4; A16–A18)
-- ═════════════════════════════════════════════════════════════════════════════

-- ── Rooms and offerings ──────────────────────────────────────────────────────

ALTER TABLE "rooms" ADD CONSTRAINT rooms_capacity CHECK (capacity > 0 AND (exam_capacity IS NULL OR exam_capacity > 0));
ALTER TABLE "rooms" ADD CONSTRAINT rooms_code_given CHECK (length(btrim(code)) > 0);
ALTER TABLE "course_offerings" ADD CONSTRAINT course_offerings_option_block_code
  CHECK (option_block_code IS NULL OR option_block_code ~ '^[A-Z0-9][A-Z0-9-]{0,15}$');

-- ── Bell schedules ───────────────────────────────────────────────────────────

CREATE UNIQUE INDEX bell_schedules_one_default ON "bell_schedules" (level_id) WHERE is_default;
ALTER TABLE "bell_schedules" ADD CONSTRAINT bell_schedules_effective_dates
  CHECK (effective_from IS NULL OR effective_to IS NULL OR effective_from <= effective_to);

ALTER TABLE "bell_schedule_slots" ADD CONSTRAINT bell_schedule_slots_day CHECK (day_of_week BETWEEN 1 AND 7);
ALTER TABLE "bell_schedule_slots" ADD CONSTRAINT bell_schedule_slots_times CHECK (end_time > start_time);
ALTER TABLE "bell_schedule_slots" ADD CONSTRAINT bell_schedule_slots_index CHECK (slot_index >= 0);
-- No two slots of one day overlap. (A date plus a time is a timestamp: the
-- day itself is arbitrary, only the clock times matter.)
ALTER TABLE "bell_schedule_slots" ADD CONSTRAINT bell_schedule_slots_no_overlap EXCLUDE USING gist (
  bell_schedule_id WITH =,
  day_of_week WITH =,
  tsrange(DATE '2000-01-03' + start_time, DATE '2000-01-03' + end_time) WITH &&
);

-- ── Teachers' own constraints ────────────────────────────────────────────────

ALTER TABLE "teacher_unavailability" ADD CONSTRAINT teacher_unavailability_day CHECK (day_of_week BETWEEN 1 AND 7);
ALTER TABLE "teacher_unavailability" ADD CONSTRAINT teacher_unavailability_times CHECK (end_time > start_time);

-- ── Timetables and their entries ─────────────────────────────────────────────

ALTER TABLE "timetables" ADD CONSTRAINT timetables_version CHECK (current_version >= 0);
ALTER TABLE "timetables" ADD CONSTRAINT timetables_published_is_complete
  CHECK (status <> 'PUBLISHED' OR (published_at IS NOT NULL AND published_by IS NOT NULL AND current_version >= 1));

ALTER TABLE "timetable_entries" ADD CONSTRAINT timetable_entries_day CHECK (day_of_week BETWEEN 1 AND 7);
ALTER TABLE "timetable_entries" ADD CONSTRAINT timetable_entries_times CHECK (end_time > start_time);
ALTER TABLE "timetable_entries" ADD CONSTRAINT timetable_entries_validity
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_from <= valid_to);
ALTER TABLE "timetable_entries" ADD CONSTRAINT timetable_entries_version CHECK (version >= 1);
-- Filled by the trigger below; never missing.
ALTER TABLE "timetable_entries" ADD CONSTRAINT timetable_entries_week_minutes_set CHECK (week_minutes IS NOT NULL);

CREATE OR REPLACE FUNCTION minutes_of(t time)
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS $$ SELECT (extract(hour FROM t) * 60 + extract(minute FROM t))::integer $$;

-- The lesson's place in the week, whatever is sent; and a lesson belongs to
-- the term its timetable is for.
CREATE OR REPLACE FUNCTION timetable_entry_place()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_ok boolean;
BEGIN
  NEW.week_minutes := int4range(
    (NEW.day_of_week - 1) * 1440 + minutes_of(NEW.start_time),
    (NEW.day_of_week - 1) * 1440 + minutes_of(NEW.end_time)
  );
  SELECT o.academic_period_id = t.academic_period_id INTO v_ok
    FROM course_offerings o, timetables t
   WHERE o.id = NEW.course_offering_id AND t.id = NEW.timetable_id;
  IF NOT coalesce(v_ok, false) THEN
    RAISE EXCEPTION 'That subject is taught in a different term from this timetable''s'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER timetable_entries_place
  BEFORE INSERT OR UPDATE ON "timetable_entries"
  FOR EACH ROW EXECUTE FUNCTION timetable_entry_place();

-- ── Bookings: the no-double-booking guarantee ────────────────────────────────

ALTER TABLE "timetable_resource_bookings" ADD CONSTRAINT timetable_resource_bookings_type
  CHECK (resource_type IN ('TEACHER', 'ROOM', 'CLASS_GROUP'));

-- One teacher, one room, one class: never two lessons at once, wherever they
-- are (A17: across levels too), on dates that overlap. Parallel electives of
-- one option block share a key, so they may (A18). Checked at the end of each
-- statement, or at commit once deferred (a swap).
ALTER TABLE "timetable_resource_bookings" ADD CONSTRAINT timetable_no_double_booking EXCLUDE USING gist (
  resource_type WITH =,
  resource_id WITH =,
  week_minutes WITH &&,
  effective_dates WITH &&,
  parallel_key WITH <>
) DEFERRABLE INITIALLY IMMEDIATE;

-- Written only by timetable_entry_rebook. Never edited.
CREATE TRIGGER timetable_resource_bookings_not_edited
  BEFORE UPDATE ON "timetable_resource_bookings"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- An entry's bookings, rebuilt from what is true now: one per teacher still
-- assigned, one for its room unless the room is a shared space, one per
-- class it is for.
CREATE OR REPLACE FUNCTION timetable_entry_rebook(p_entry_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_entry  timetable_entries;
  v_dates  daterange;
  v_block  text;
BEGIN
  DELETE FROM timetable_resource_bookings WHERE timetable_entry_id = p_entry_id;
  SELECT * INTO v_entry FROM timetable_entries WHERE id = p_entry_id;
  IF v_entry.id IS NULL THEN
    RETURN;
  END IF;
  SELECT daterange(coalesce(v_entry.valid_from, p.start_date), coalesce(v_entry.valid_to, p.end_date), '[]')
    INTO v_dates
    FROM timetables t JOIN academic_periods p ON p.id = t.academic_period_id
   WHERE t.id = v_entry.timetable_id;
  SELECT option_block_code INTO v_block FROM course_offerings WHERE id = v_entry.course_offering_id;

  INSERT INTO timetable_resource_bookings (id, timetable_entry_id, resource_type, resource_id, week_minutes, effective_dates, parallel_key)
  SELECT b.id, v_entry.id, 'TEACHER', b.teacher_user_id, v_entry.week_minutes, v_dates, b.id
    FROM (SELECT gen_random_uuid() AS id, teacher_user_id FROM course_offering_teachers
           WHERE course_offering_id = v_entry.course_offering_id AND unassigned_at IS NULL) b;

  IF v_entry.room_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM rooms WHERE id = v_entry.room_id AND is_shared_space) THEN
    INSERT INTO timetable_resource_bookings (id, timetable_entry_id, resource_type, resource_id, week_minutes, effective_dates, parallel_key)
    SELECT b.id, v_entry.id, 'ROOM', v_entry.room_id, v_entry.week_minutes, v_dates, b.id
      FROM (SELECT gen_random_uuid() AS id) b;
  END IF;

  INSERT INTO timetable_resource_bookings (id, timetable_entry_id, resource_type, resource_id, week_minutes, effective_dates, parallel_key)
  SELECT b.id, v_entry.id, 'CLASS_GROUP', b.class_group_id, v_entry.week_minutes, v_dates,
         CASE WHEN v_block IS NULL THEN b.id
              ELSE md5(v_entry.timetable_id::text || ':' || v_block || ':' || b.class_group_id::text)::uuid END
    FROM (SELECT gen_random_uuid() AS id, class_group_id FROM course_offering_audiences
           WHERE course_offering_id = v_entry.course_offering_id) b;
END;
$$;

CREATE OR REPLACE FUNCTION timetable_entry_rebook_trigger()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM timetable_entry_rebook(NEW.id);
  RETURN NULL;
END;
$$;

CREATE TRIGGER timetable_entries_rebook
  AFTER INSERT OR UPDATE OF course_offering_id, day_of_week, start_time, end_time, room_id, valid_from, valid_to
  ON "timetable_entries"
  FOR EACH ROW EXECUTE FUNCTION timetable_entry_rebook_trigger();

-- Whatever an entry's bookings depend on, changing it rebuilds them, so a
-- teacher given a subject is checked against what they already teach.
CREATE OR REPLACE FUNCTION timetable_rebook_offering()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_offering uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.course_offering_id ELSE NEW.course_offering_id END;
  v_entry uuid;
BEGIN
  FOR v_entry IN SELECT id FROM timetable_entries WHERE course_offering_id = v_offering LOOP
    PERFORM timetable_entry_rebook(v_entry);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER course_offering_teachers_rebook
  AFTER INSERT OR UPDATE OR DELETE ON "course_offering_teachers"
  FOR EACH ROW EXECUTE FUNCTION timetable_rebook_offering();
CREATE TRIGGER course_offering_audiences_rebook
  AFTER INSERT OR UPDATE OR DELETE ON "course_offering_audiences"
  FOR EACH ROW EXECUTE FUNCTION timetable_rebook_offering();

CREATE OR REPLACE FUNCTION timetable_rebook_by_block()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_entry uuid;
BEGIN
  FOR v_entry IN SELECT id FROM timetable_entries WHERE course_offering_id = NEW.id LOOP
    PERFORM timetable_entry_rebook(v_entry);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER course_offerings_rebook
  AFTER UPDATE OF option_block_code ON "course_offerings"
  FOR EACH ROW EXECUTE FUNCTION timetable_rebook_by_block();

CREATE OR REPLACE FUNCTION timetable_rebook_by_room()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_entry uuid;
BEGIN
  FOR v_entry IN SELECT id FROM timetable_entries WHERE room_id = NEW.id LOOP
    PERFORM timetable_entry_rebook(v_entry);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER rooms_rebook
  AFTER UPDATE OF is_shared_space ON "rooms"
  FOR EACH ROW EXECUTE FUNCTION timetable_rebook_by_room();

-- ── Versions: append-only ────────────────────────────────────────────────────

ALTER TABLE "timetable_versions" ADD CONSTRAINT timetable_versions_number CHECK (version >= 1);
CREATE TRIGGER timetable_versions_append_only
  BEFORE UPDATE OR DELETE ON "timetable_versions"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
