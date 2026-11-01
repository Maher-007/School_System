-- ─────────────────────────────────────────────────────────────────────────────
-- Class timetable, stage T3: dated lessons. The published timetable is a
-- week; a register is for a day. Lessons (class_sessions) are made from the
-- published timetable for the days ahead, skipping the days with no lessons.
-- ─────────────────────────────────────────────────────────────────────────────

-- AlterTable
ALTER TABLE "class_sessions" ADD COLUMN "timetable_id" UUID,
ADD COLUMN "timetable_entry_id" UUID,
ADD COLUMN "room_id" UUID;

-- AlterTable
ALTER TABLE "timetables" ADD COLUMN "lessons_dated_through" DATE,
ADD COLUMN "lessons_dated_version" INTEGER;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_timetable_id_fkey" FOREIGN KEY ("timetable_id") REFERENCES "timetables"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ═════════════════════════════════════════════════════════════════════════════
-- The rules (schema §10)
-- ═════════════════════════════════════════════════════════════════════════════

-- timetable_entry_id names the lesson in the PUBLISHED version it was made
-- from, so it has no foreign key: the working timetable's entries are changed
-- and deleted while that version stands, and its lessons with it.
CREATE UNIQUE INDEX class_sessions_entry_date
  ON "class_sessions" (timetable_entry_id, session_date) WHERE timetable_entry_id IS NOT NULL;
ALTER TABLE "class_sessions" ADD CONSTRAINT class_sessions_entry_has_timetable
  CHECK (timetable_entry_id IS NULL OR timetable_id IS NOT NULL);
CREATE INDEX class_sessions_timetable_date
  ON "class_sessions" (timetable_id, session_date) WHERE timetable_id IS NOT NULL;

-- Lessons are only ever made from a published version.
ALTER TABLE "timetables" ADD CONSTRAINT timetables_lessons_dated_once_published
  CHECK (lessons_dated_through IS NULL OR current_version > 0);
