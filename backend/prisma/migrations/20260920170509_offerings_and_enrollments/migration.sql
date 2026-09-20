-- CreateEnum
CREATE TYPE "offering_status" AS ENUM ('PLANNED', 'ACTIVE', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "class_enrollment_status" AS ENUM ('ACTIVE', 'TRANSFERRED', 'WITHDRAWN', 'COMPLETED');

-- CreateEnum
CREATE TYPE "course_enrollment_status" AS ENUM ('REGISTERED', 'DROPPED', 'WITHDRAWN', 'COMPLETED');

-- CreateTable
CREATE TABLE "course_offerings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "academic_period_id" UUID NOT NULL,
    "level_id" UUID NOT NULL,
    "period_type" "period_type" NOT NULL,
    "course_id" UUID NOT NULL,
    "section_code" TEXT NOT NULL DEFAULT 'A',
    "display_name" TEXT,
    "periods_per_week" SMALLINT NOT NULL,
    "session_length" SMALLINT NOT NULL DEFAULT 1,
    "credit_hours" DECIMAL(3,1),
    "max_enrollment" INTEGER,
    "status" "offering_status" NOT NULL DEFAULT 'PLANNED',

    CONSTRAINT "course_offerings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "class_group_enrollments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "student_id" UUID NOT NULL,
    "class_group_id" UUID NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "status" "class_enrollment_status" NOT NULL DEFAULT 'ACTIVE',
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "created_by" UUID NOT NULL,

    CONSTRAINT "class_group_enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_enrollments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "student_id" UUID NOT NULL,
    "course_offering_id" UUID NOT NULL,
    "academic_period_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "status" "course_enrollment_status" NOT NULL DEFAULT 'REGISTERED',
    "attempt_number" SMALLINT NOT NULL DEFAULT 1,
    "registered_by" UUID NOT NULL,
    "dropped_at" TIMESTAMPTZ(6),
    "drop_reason" TEXT,

    CONSTRAINT "course_enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "course_offerings_level_id_status_idx" ON "course_offerings"("level_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "course_offerings_academic_period_id_course_id_section_code_key" ON "course_offerings"("academic_period_id", "course_id", "section_code");

-- CreateIndex
CREATE UNIQUE INDEX "course_offerings_id_academic_period_id_course_id_key" ON "course_offerings"("id", "academic_period_id", "course_id");

-- CreateIndex
CREATE INDEX "class_group_enrollments_class_group_id_idx" ON "class_group_enrollments"("class_group_id");

-- CreateIndex
CREATE INDEX "course_enrollments_course_offering_id_idx" ON "course_enrollments"("course_offering_id");

-- CreateIndex
CREATE INDEX "course_enrollments_student_id_academic_period_id_idx" ON "course_enrollments"("student_id", "academic_period_id");

-- CreateIndex
CREATE UNIQUE INDEX "course_enrollments_student_id_course_offering_id_key" ON "course_enrollments"("student_id", "course_offering_id");

-- AddForeignKey
ALTER TABLE "course_offerings" ADD CONSTRAINT "course_offerings_academic_period_id_level_id_period_type_fkey" FOREIGN KEY ("academic_period_id", "level_id", "period_type") REFERENCES "academic_periods"("id", "level_id", "period_type") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_offerings" ADD CONSTRAINT "course_offerings_course_id_level_id_fkey" FOREIGN KEY ("course_id", "level_id") REFERENCES "courses"("id", "level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "class_group_enrollments" ADD CONSTRAINT "class_group_enrollments_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "class_group_enrollments" ADD CONSTRAINT "class_group_enrollments_class_group_id_academic_year_id_fkey" FOREIGN KEY ("class_group_id", "academic_year_id") REFERENCES "class_groups"("id", "academic_year_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "class_group_enrollments" ADD CONSTRAINT "class_group_enrollments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_enrollments" ADD CONSTRAINT "course_enrollments_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_enrollments" ADD CONSTRAINT "course_enrollments_course_offering_id_academic_period_id_c_fkey" FOREIGN KEY ("course_offering_id", "academic_period_id", "course_id") REFERENCES "course_offerings"("id", "academic_period_id", "course_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_enrollments" ADD CONSTRAINT "course_enrollments_registered_by_fkey" FOREIGN KEY ("registered_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
