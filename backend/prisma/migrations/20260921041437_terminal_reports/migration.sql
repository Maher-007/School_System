-- CreateEnum
CREATE TYPE "report_status" AS ENUM ('DRAFT', 'ADMIN_REVIEWED', 'PUBLISHED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "batch_status" AS ENUM ('DRAFT', 'ADMIN_REVIEWED', 'PUBLISHED', 'PARTIALLY_PUBLISHED');

-- CreateEnum
CREATE TYPE "signoff_role" AS ENUM ('CLASS_TEACHER', 'HEAD_OF_DEPARTMENT', 'HEAD_OF_SCHOOL', 'DEAN', 'REGISTRAR');

-- CreateEnum
CREATE TYPE "promotion_decision" AS ENUM ('PROMOTED', 'REPEATED', 'ON_PROBATION', 'GRADUATED', 'NOT_APPLICABLE');

-- CreateTable
CREATE TABLE "report_card_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "academic_period_id" UUID NOT NULL,
    "class_group_id" UUID NOT NULL,
    "status" "batch_status" NOT NULL DEFAULT 'DRAFT',
    "student_count" INTEGER NOT NULL DEFAULT 0,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "published_by" UUID,
    "published_at" TIMESTAMPTZ(6),

    CONSTRAINT "report_card_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_cards" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "student_id" UUID NOT NULL,
    "academic_period_id" UUID NOT NULL,
    "level_id" UUID NOT NULL,
    "period_type" "period_type" NOT NULL,
    "class_group_id" UUID,
    "batch_id" UUID,
    "status" "report_status" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "subjects_count" SMALLINT NOT NULL DEFAULT 0,
    "total_score_sum" DECIMAL(7,2),
    "overall_average" DECIMAL(5,2),
    "overall_position" INTEGER,
    "position_tied" BOOLEAN NOT NULL DEFAULT false,
    "class_size" INTEGER,
    "semester_credits_attempted" DECIMAL(5,1),
    "semester_credits_earned" DECIMAL(5,1),
    "semester_quality_points" DECIMAL(7,2),
    "semester_gpa" DECIMAL(4,2),
    "cumulative_credits" DECIMAL(6,1),
    "cumulative_quality_points" DECIMAL(8,2),
    "cgpa" DECIMAL(4,2),
    "attendance_sessions_recorded" INTEGER,
    "attendance_sessions_present" INTEGER,
    "attendance_rate" DECIMAL(5,2),
    "days_school_open" SMALLINT,
    "days_present" SMALLINT,
    "conduct" TEXT,
    "attitude" TEXT,
    "interest" TEXT,
    "class_teacher_remark" TEXT,
    "head_remark" TEXT,
    "promotion_decision" "promotion_decision",
    "next_period_begins_on" DATE,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "published_by" UUID,
    "published_at" TIMESTAMPTZ(6),
    "withdrawn_reason" TEXT,
    "pdf_sha256" BYTEA,

    CONSTRAINT "report_cards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_card_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "report_card_id" UUID NOT NULL,
    "course_result_id" UUID NOT NULL,
    "course_offering_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "course_code" TEXT NOT NULL,
    "course_name" TEXT NOT NULL,
    "teacher_name" TEXT,
    "credit_hours" DECIMAL(3,1),
    "total_score" DECIMAL(5,2),
    "grade_label" TEXT,
    "grade_point" DECIMAL(3,2),
    "quality_points" DECIMAL(6,2),
    "is_pass" BOOLEAN,
    "position" INTEGER,
    "position_tied" BOOLEAN NOT NULL DEFAULT false,
    "class_size" INTEGER NOT NULL,
    "class_average" DECIMAL(5,2),
    "class_highest" DECIMAL(5,2),
    "subject_attendance_rate" DECIMAL(5,2),
    "teacher_remark" TEXT,
    "sort_order" SMALLINT NOT NULL,

    CONSTRAINT "report_card_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_card_line_components" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "report_card_line_id" UUID NOT NULL,
    "component_code" TEXT NOT NULL,
    "component_name" TEXT NOT NULL,
    "component_group" "component_group" NOT NULL,
    "weight_percent" DECIMAL(5,2) NOT NULL,
    "max_raw_score" DECIMAL(6,2) NOT NULL,
    "raw_score" DECIMAL(6,2),
    "special_code" "mark_special_code",
    "weighted_score" DECIMAL(5,2),

    CONSTRAINT "report_card_line_components_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_card_signoffs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "report_card_batch_id" UUID,
    "report_card_id" UUID,
    "signer_role" "signoff_role" NOT NULL,
    "signer_user_id" UUID NOT NULL,
    "remark" TEXT,

    CONSTRAINT "report_card_signoffs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_card_revisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "report_card_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "originally_published_at" TIMESTAMPTZ(6) NOT NULL,
    "superseded_by" UUID NOT NULL,
    "reason" TEXT NOT NULL,

    CONSTRAINT "report_card_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "report_card_batches_status_idx" ON "report_card_batches"("status");

-- CreateIndex
CREATE UNIQUE INDEX "report_card_batches_academic_period_id_class_group_id_key" ON "report_card_batches"("academic_period_id", "class_group_id");

-- CreateIndex
CREATE INDEX "report_cards_academic_period_id_class_group_id_status_idx" ON "report_cards"("academic_period_id", "class_group_id", "status");

-- CreateIndex
CREATE INDEX "report_cards_student_id_academic_period_id_status_idx" ON "report_cards"("student_id", "academic_period_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "report_cards_student_id_academic_period_id_key" ON "report_cards"("student_id", "academic_period_id");

-- CreateIndex
CREATE INDEX "report_card_lines_course_offering_id_idx" ON "report_card_lines"("course_offering_id");

-- CreateIndex
CREATE INDEX "report_card_lines_course_id_idx" ON "report_card_lines"("course_id");

-- CreateIndex
CREATE UNIQUE INDEX "report_card_lines_report_card_id_course_offering_id_key" ON "report_card_lines"("report_card_id", "course_offering_id");

-- CreateIndex
CREATE UNIQUE INDEX "report_card_line_components_report_card_line_id_component_c_key" ON "report_card_line_components"("report_card_line_id", "component_code");

-- CreateIndex
CREATE INDEX "report_card_signoffs_signer_user_id_idx" ON "report_card_signoffs"("signer_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "report_card_revisions_report_card_id_version_key" ON "report_card_revisions"("report_card_id", "version");

-- AddForeignKey
ALTER TABLE "report_card_batches" ADD CONSTRAINT "report_card_batches_academic_period_id_fkey" FOREIGN KEY ("academic_period_id") REFERENCES "academic_periods"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_batches" ADD CONSTRAINT "report_card_batches_class_group_id_fkey" FOREIGN KEY ("class_group_id") REFERENCES "class_groups"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_batches" ADD CONSTRAINT "report_card_batches_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_batches" ADD CONSTRAINT "report_card_batches_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_cards" ADD CONSTRAINT "report_cards_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_cards" ADD CONSTRAINT "report_cards_academic_period_id_level_id_period_type_fkey" FOREIGN KEY ("academic_period_id", "level_id", "period_type") REFERENCES "academic_periods"("id", "level_id", "period_type") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_cards" ADD CONSTRAINT "report_cards_class_group_id_fkey" FOREIGN KEY ("class_group_id") REFERENCES "class_groups"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_cards" ADD CONSTRAINT "report_cards_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "report_card_batches"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_cards" ADD CONSTRAINT "report_cards_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_cards" ADD CONSTRAINT "report_cards_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_lines" ADD CONSTRAINT "report_card_lines_report_card_id_fkey" FOREIGN KEY ("report_card_id") REFERENCES "report_cards"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_lines" ADD CONSTRAINT "report_card_lines_course_result_id_fkey" FOREIGN KEY ("course_result_id") REFERENCES "course_results"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_lines" ADD CONSTRAINT "report_card_lines_course_offering_id_fkey" FOREIGN KEY ("course_offering_id") REFERENCES "course_offerings"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_lines" ADD CONSTRAINT "report_card_lines_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_line_components" ADD CONSTRAINT "report_card_line_components_report_card_line_id_fkey" FOREIGN KEY ("report_card_line_id") REFERENCES "report_card_lines"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_signoffs" ADD CONSTRAINT "report_card_signoffs_report_card_batch_id_fkey" FOREIGN KEY ("report_card_batch_id") REFERENCES "report_card_batches"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_signoffs" ADD CONSTRAINT "report_card_signoffs_report_card_id_fkey" FOREIGN KEY ("report_card_id") REFERENCES "report_cards"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_signoffs" ADD CONSTRAINT "report_card_signoffs_signer_user_id_fkey" FOREIGN KEY ("signer_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_revisions" ADD CONSTRAINT "report_card_revisions_report_card_id_fkey" FOREIGN KEY ("report_card_id") REFERENCES "report_cards"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "report_card_revisions" ADD CONSTRAINT "report_card_revisions_superseded_by_fkey" FOREIGN KEY ("superseded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
