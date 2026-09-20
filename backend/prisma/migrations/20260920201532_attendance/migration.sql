-- CreateEnum
CREATE TYPE "class_session_status" AS ENUM ('SCHEDULED', 'HELD', 'CANCELLED');

-- CreateEnum
CREATE TYPE "attendance_mark" AS ENUM ('PRESENT', 'ABSENT', 'LATE', 'EXCUSED');

-- CreateTable
CREATE TABLE "class_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "course_offering_id" UUID NOT NULL,
    "academic_period_id" UUID NOT NULL,
    "session_date" DATE NOT NULL,
    "start_time" TIME(0) NOT NULL,
    "end_time" TIME(0) NOT NULL,
    "taught_by_user_id" UUID,
    "status" "class_session_status" NOT NULL DEFAULT 'SCHEDULED',
    "cancellation_reason" TEXT,
    "attendance_submitted_at" TIMESTAMPTZ(6),
    "attendance_submitted_by" UUID,

    CONSTRAINT "class_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_attendance_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "class_session_id" UUID NOT NULL,
    "course_enrollment_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "session_date" DATE NOT NULL,
    "academic_period_id" UUID NOT NULL,
    "status" "attendance_mark" NOT NULL,
    "minutes_late" SMALLINT,
    "excuse_note" TEXT,
    "recorded_by" UUID NOT NULL,
    "updated_by" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "student_attendance_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "class_sessions_course_offering_id_session_date_idx" ON "class_sessions"("course_offering_id", "session_date");

-- CreateIndex
CREATE INDEX "class_sessions_session_date_idx" ON "class_sessions"("session_date");

-- CreateIndex
CREATE INDEX "student_attendance_records_student_id_session_date_idx" ON "student_attendance_records"("student_id", "session_date");

-- CreateIndex
CREATE INDEX "student_attendance_records_course_enrollment_id_idx" ON "student_attendance_records"("course_enrollment_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_attendance_records_class_session_id_student_id_key" ON "student_attendance_records"("class_session_id", "student_id");

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_course_offering_id_fkey" FOREIGN KEY ("course_offering_id") REFERENCES "course_offerings"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_taught_by_user_id_fkey" FOREIGN KEY ("taught_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "class_sessions" ADD CONSTRAINT "class_sessions_attendance_submitted_by_fkey" FOREIGN KEY ("attendance_submitted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_attendance_records" ADD CONSTRAINT "student_attendance_records_class_session_id_fkey" FOREIGN KEY ("class_session_id") REFERENCES "class_sessions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_attendance_records" ADD CONSTRAINT "student_attendance_records_course_enrollment_id_fkey" FOREIGN KEY ("course_enrollment_id") REFERENCES "course_enrollments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_attendance_records" ADD CONSTRAINT "student_attendance_records_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_attendance_records" ADD CONSTRAINT "student_attendance_records_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_attendance_records" ADD CONSTRAINT "student_attendance_records_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
