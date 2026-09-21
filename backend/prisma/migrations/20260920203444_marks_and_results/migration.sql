-- CreateEnum
CREATE TYPE "grading_scale_type" AS ENUM ('GRADE_BANDS', 'GRADE_POINTS');

-- CreateEnum
CREATE TYPE "config_status" AS ENUM ('DRAFT', 'ACTIVE', 'RETIRED');

-- CreateEnum
CREATE TYPE "component_group" AS ENUM ('CONTINUOUS_ASSESSMENT', 'EXAMINATION');

-- CreateEnum
CREATE TYPE "mark_special_code" AS ENUM ('ABSENT', 'EXEMPT', 'INCOMPLETE');

-- CreateEnum
CREATE TYPE "result_status" AS ENUM ('IN_PROGRESS', 'SUBMITTED', 'LOCKED');

-- CreateEnum
CREATE TYPE "mark_change_phase" AS ENUM ('BEFORE_PUBLICATION', 'AFTER_PUBLICATION');

-- AlterTable
ALTER TABLE "course_offerings" ADD COLUMN     "assessment_scheme_id" UUID,
ADD COLUMN     "grading_scale_id" UUID;

-- CreateTable
CREATE TABLE "grading_scales" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "name" TEXT NOT NULL,
    "level_id" UUID,
    "scale_type" "grading_scale_type" NOT NULL,
    "version" SMALLINT NOT NULL DEFAULT 1,
    "supersedes_id" UUID,
    "pass_mark" DECIMAL(5,2) NOT NULL,
    "score_decimals" SMALLINT NOT NULL DEFAULT 0,
    "status" "config_status" NOT NULL DEFAULT 'DRAFT',
    "description" TEXT,
    "created_by" UUID NOT NULL,

    CONSTRAINT "grading_scales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "grading_scale_bands" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "grading_scale_id" UUID NOT NULL,
    "scale_type" "grading_scale_type" NOT NULL,
    "min_score" DECIMAL(5,2) NOT NULL,
    "grade_label" TEXT NOT NULL,
    "grade_point" DECIMAL(3,2),
    "interpretation" TEXT,
    "is_pass" BOOLEAN NOT NULL,
    "sort_order" SMALLINT NOT NULL,

    CONSTRAINT "grading_scale_bands_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_schemes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "name" TEXT NOT NULL,
    "level_id" UUID,
    "course_id" UUID,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "status" "config_status" NOT NULL DEFAULT 'DRAFT',
    "locked_at" TIMESTAMPTZ(6),

    CONSTRAINT "assessment_schemes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assessment_components" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "assessment_scheme_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "component_group" "component_group" NOT NULL,
    "weight_percent" DECIMAL(5,2) NOT NULL,
    "max_raw_score" DECIMAL(6,2) NOT NULL,
    "is_required" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" SMALLINT NOT NULL,

    CONSTRAINT "assessment_components_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "course_enrollment_id" UUID NOT NULL,
    "assessment_component_id" UUID NOT NULL,
    "course_offering_id" UUID NOT NULL,
    "raw_score" DECIMAL(6,2),
    "special_code" "mark_special_code",
    "entered_by" UUID NOT NULL,
    "updated_by" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "marks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mark_revisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mark_id" UUID NOT NULL,
    "old_raw_score" DECIMAL(6,2),
    "new_raw_score" DECIMAL(6,2),
    "old_special_code" "mark_special_code",
    "new_special_code" "mark_special_code",
    "phase" "mark_change_phase" NOT NULL,
    "reason" TEXT,
    "changed_by" UUID NOT NULL,

    CONSTRAINT "mark_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "course_results" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "course_enrollment_id" UUID NOT NULL,
    "course_offering_id" UUID NOT NULL,
    "academic_period_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "total_score" DECIMAL(5,2),
    "grading_scale_id" UUID,
    "grading_scale_band_id" UUID,
    "grade_label" TEXT,
    "grade_point" DECIMAL(3,2),
    "credit_hours" DECIMAL(3,1),
    "quality_points" DECIMAL(6,2),
    "is_pass" BOOLEAN,
    "position" INTEGER,
    "position_tied" BOOLEAN NOT NULL DEFAULT false,
    "teacher_remark" TEXT,
    "status" "result_status" NOT NULL DEFAULT 'IN_PROGRESS',
    "computed_at" TIMESTAMPTZ(6),
    "submitted_by" UUID,
    "submitted_at" TIMESTAMPTZ(6),
    "locked_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "course_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "grading_scales_level_id_status_idx" ON "grading_scales"("level_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "grading_scales_id_scale_type_key" ON "grading_scales"("id", "scale_type");

-- CreateIndex
CREATE INDEX "grading_scale_bands_grading_scale_id_sort_order_idx" ON "grading_scale_bands"("grading_scale_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "grading_scale_bands_grading_scale_id_min_score_key" ON "grading_scale_bands"("grading_scale_id", "min_score");

-- CreateIndex
CREATE UNIQUE INDEX "grading_scale_bands_grading_scale_id_grade_label_key" ON "grading_scale_bands"("grading_scale_id", "grade_label");

-- CreateIndex
CREATE INDEX "assessment_schemes_status_idx" ON "assessment_schemes"("status");

-- CreateIndex
CREATE INDEX "assessment_components_assessment_scheme_id_sort_order_idx" ON "assessment_components"("assessment_scheme_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "assessment_components_assessment_scheme_id_code_key" ON "assessment_components"("assessment_scheme_id", "code");

-- CreateIndex
CREATE INDEX "marks_course_offering_id_assessment_component_id_idx" ON "marks"("course_offering_id", "assessment_component_id");

-- CreateIndex
CREATE UNIQUE INDEX "marks_course_enrollment_id_assessment_component_id_key" ON "marks"("course_enrollment_id", "assessment_component_id");

-- CreateIndex
CREATE INDEX "mark_revisions_mark_id_created_at_idx" ON "mark_revisions"("mark_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "course_results_course_enrollment_id_key" ON "course_results"("course_enrollment_id");

-- CreateIndex
CREATE INDEX "course_results_course_offering_id_total_score_idx" ON "course_results"("course_offering_id", "total_score" DESC);

-- CreateIndex
CREATE INDEX "course_results_student_id_academic_period_id_idx" ON "course_results"("student_id", "academic_period_id");

-- AddForeignKey
ALTER TABLE "course_offerings" ADD CONSTRAINT "course_offerings_assessment_scheme_id_fkey" FOREIGN KEY ("assessment_scheme_id") REFERENCES "assessment_schemes"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_offerings" ADD CONSTRAINT "course_offerings_grading_scale_id_fkey" FOREIGN KEY ("grading_scale_id") REFERENCES "grading_scales"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "grading_scales" ADD CONSTRAINT "grading_scales_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "grading_scales" ADD CONSTRAINT "grading_scales_supersedes_id_fkey" FOREIGN KEY ("supersedes_id") REFERENCES "grading_scales"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "grading_scales" ADD CONSTRAINT "grading_scales_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "grading_scale_bands" ADD CONSTRAINT "grading_scale_bands_grading_scale_id_scale_type_fkey" FOREIGN KEY ("grading_scale_id", "scale_type") REFERENCES "grading_scales"("id", "scale_type") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_schemes" ADD CONSTRAINT "assessment_schemes_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_schemes" ADD CONSTRAINT "assessment_schemes_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "assessment_components" ADD CONSTRAINT "assessment_components_assessment_scheme_id_fkey" FOREIGN KEY ("assessment_scheme_id") REFERENCES "assessment_schemes"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "marks" ADD CONSTRAINT "marks_course_enrollment_id_fkey" FOREIGN KEY ("course_enrollment_id") REFERENCES "course_enrollments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "marks" ADD CONSTRAINT "marks_assessment_component_id_fkey" FOREIGN KEY ("assessment_component_id") REFERENCES "assessment_components"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "marks" ADD CONSTRAINT "marks_course_offering_id_fkey" FOREIGN KEY ("course_offering_id") REFERENCES "course_offerings"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "marks" ADD CONSTRAINT "marks_entered_by_fkey" FOREIGN KEY ("entered_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "marks" ADD CONSTRAINT "marks_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "mark_revisions" ADD CONSTRAINT "mark_revisions_mark_id_fkey" FOREIGN KEY ("mark_id") REFERENCES "marks"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "mark_revisions" ADD CONSTRAINT "mark_revisions_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_results" ADD CONSTRAINT "course_results_course_enrollment_id_fkey" FOREIGN KEY ("course_enrollment_id") REFERENCES "course_enrollments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_results" ADD CONSTRAINT "course_results_course_offering_id_fkey" FOREIGN KEY ("course_offering_id") REFERENCES "course_offerings"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_results" ADD CONSTRAINT "course_results_academic_period_id_fkey" FOREIGN KEY ("academic_period_id") REFERENCES "academic_periods"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_results" ADD CONSTRAINT "course_results_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_results" ADD CONSTRAINT "course_results_grading_scale_id_fkey" FOREIGN KEY ("grading_scale_id") REFERENCES "grading_scales"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_results" ADD CONSTRAINT "course_results_grading_scale_band_id_fkey" FOREIGN KEY ("grading_scale_band_id") REFERENCES "grading_scale_bands"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_results" ADD CONSTRAINT "course_results_submitted_by_fkey" FOREIGN KEY ("submitted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
