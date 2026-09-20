-- CreateEnum
CREATE TYPE "period_type" AS ENUM ('TERM', 'SEMESTER');

-- CreateEnum
CREATE TYPE "staff_type" AS ENUM ('TEACHING', 'NON_TEACHING');

-- CreateEnum
CREATE TYPE "employment_status" AS ENUM ('ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'EXITED');

-- CreateEnum
CREATE TYPE "student_status" AS ENUM ('ACTIVE', 'SUSPENDED', 'DEFERRED', 'WITHDRAWN', 'TRANSFERRED_OUT', 'GRADUATED');

-- CreateEnum
CREATE TYPE "boarding_status" AS ENUM ('DAY', 'BOARDER');

-- CreateEnum
CREATE TYPE "guardian_relationship" AS ENUM ('MOTHER', 'FATHER', 'GUARDIAN', 'GRANDPARENT', 'SIBLING', 'SPONSOR', 'OTHER');

-- CreateEnum
CREATE TYPE "guardian_link_status" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED', 'REVOKED');

-- CreateEnum
CREATE TYPE "guardian_link_method" AS ENUM ('LINK_CODE', 'ADMIN_APPROVAL', 'ADMIN_CREATED');

-- CreateEnum
CREATE TYPE "link_code_purpose" AS ENUM ('GUARDIAN_LINK', 'STUDENT_ACTIVATION');

-- CreateEnum
CREATE TYPE "request_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "institutions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "singleton" BOOLEAN NOT NULL DEFAULT true,
    "name" TEXT NOT NULL,
    "short_name" TEXT NOT NULL,
    "motto" TEXT,
    "logo_file_id" UUID,
    "address" TEXT NOT NULL,
    "phone_e164" TEXT,
    "email" CITEXT,
    "website_url" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'Africa/Accra',
    "country_code" CHAR(2) NOT NULL DEFAULT 'GH',
    "currency" CHAR(3) NOT NULL DEFAULT 'GHS',
    "letterhead" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "institutions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "key" TEXT NOT NULL,
    "namespace" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "levels" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "period_type" "period_type" NOT NULL,
    "periods_per_year" SMALLINT NOT NULL,
    "show_class_positions" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" SMALLINT NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "levels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "faculties" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "level_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "dean_user_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "faculties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "level_id" UUID NOT NULL,
    "faculty_id" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "head_user_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programmes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "level_id" UUID NOT NULL,
    "department_id" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "award_title" TEXT,
    "duration_years" SMALLINT NOT NULL,
    "min_credits_to_graduate" DECIMAL(5,1),
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "programmes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "year_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "level_id" UUID NOT NULL,
    "ordinal" SMALLINT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "year_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_profiles" (
    "user_id" UUID NOT NULL,
    "staff_number" TEXT NOT NULL,
    "staff_type" "staff_type" NOT NULL,
    "job_title" TEXT NOT NULL,
    "primary_level_id" UUID,
    "department_id" UUID,
    "employment_status" "employment_status" NOT NULL DEFAULT 'ACTIVE',
    "employment_start_date" DATE,
    "employment_end_date" DATE,
    "office_location" TEXT,
    "work_phone_e164" TEXT,
    "work_email" CITEXT,
    "max_periods_per_day" SMALLINT,
    "max_periods_per_week" SMALLINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "staff_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "staff_contact_visibility" (
    "user_id" UUID NOT NULL,
    "show_work_phone" BOOLEAN NOT NULL DEFAULT false,
    "allow_call" BOOLEAN NOT NULL DEFAULT false,
    "allow_sms" BOOLEAN NOT NULL DEFAULT false,
    "show_work_email" BOOLEAN NOT NULL DEFAULT false,
    "show_office_location" BOOLEAN NOT NULL DEFAULT false,
    "show_available_hours" BOOLEAN NOT NULL DEFAULT false,
    "available_hours_note" TEXT,
    "admin_restricted" BOOLEAN NOT NULL DEFAULT false,
    "admin_restricted_by" UUID,
    "updated_by" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "staff_contact_visibility_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "students" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "user_id" UUID NOT NULL,
    "admission_number" TEXT NOT NULL,
    "index_number" TEXT,
    "current_level_id" UUID NOT NULL,
    "current_programme_id" UUID,
    "admission_date" DATE NOT NULL,
    "expected_completion_date" DATE,
    "exit_date" DATE,
    "status" "student_status" NOT NULL DEFAULT 'ACTIVE',
    "boarding_status" "boarding_status" NOT NULL DEFAULT 'DAY',
    "nationality" CHAR(2),
    "home_address" TEXT,
    "previous_school" TEXT,
    "welfare_notes_enc" BYTEA,
    "welfare_key_version" SMALLINT,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "students_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_guardians" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "student_id" UUID NOT NULL,
    "guardian_user_id" UUID NOT NULL,
    "relationship" "guardian_relationship" NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "receives_academic_notifications" BOOLEAN NOT NULL DEFAULT true,
    "receives_financial_notifications" BOOLEAN NOT NULL DEFAULT true,
    "can_make_payments" BOOLEAN NOT NULL DEFAULT true,
    "status" "guardian_link_status" NOT NULL,
    "linked_via" "guardian_link_method" NOT NULL,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by" UUID,
    "revoke_reason" TEXT,

    CONSTRAINT "student_guardians_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "link_codes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "purpose" "link_code_purpose" NOT NULL,
    "student_id" UUID NOT NULL,
    "code_hash" BYTEA NOT NULL,
    "code_hint" TEXT NOT NULL,
    "issued_by" UUID NOT NULL,
    "issued_to_note" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "redeemed_at" TIMESTAMPTZ(6),
    "redeemed_by" UUID,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "link_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guardian_link_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "requester_user_id" UUID NOT NULL,
    "submitted_admission_number" TEXT NOT NULL,
    "submitted_student_first_name" TEXT NOT NULL,
    "submitted_student_dob" DATE,
    "relationship" "guardian_relationship" NOT NULL,
    "evidence_file_id" UUID,
    "resolved_student_id" UUID,
    "status" "request_status" NOT NULL DEFAULT 'PENDING',
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "review_note" TEXT,

    CONSTRAINT "guardian_link_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "institutions_singleton_key" ON "institutions"("singleton");

-- CreateIndex
CREATE INDEX "settings_namespace_idx" ON "settings"("namespace");

-- CreateIndex
CREATE UNIQUE INDEX "levels_code_key" ON "levels"("code");

-- CreateIndex
CREATE UNIQUE INDEX "levels_id_period_type_key" ON "levels"("id", "period_type");

-- CreateIndex
CREATE UNIQUE INDEX "faculties_level_id_code_key" ON "faculties"("level_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "faculties_id_level_id_key" ON "faculties"("id", "level_id");

-- CreateIndex
CREATE UNIQUE INDEX "departments_level_id_code_key" ON "departments"("level_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "programmes_level_id_code_key" ON "programmes"("level_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "year_groups_level_id_ordinal_key" ON "year_groups"("level_id", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "year_groups_id_level_id_key" ON "year_groups"("id", "level_id");

-- CreateIndex
CREATE UNIQUE INDEX "staff_profiles_staff_number_key" ON "staff_profiles"("staff_number");

-- CreateIndex
CREATE INDEX "staff_profiles_department_id_employment_status_idx" ON "staff_profiles"("department_id", "employment_status");

-- CreateIndex
CREATE INDEX "staff_profiles_primary_level_id_employment_status_idx" ON "staff_profiles"("primary_level_id", "employment_status");

-- CreateIndex
CREATE UNIQUE INDEX "students_user_id_key" ON "students"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "students_admission_number_key" ON "students"("admission_number");

-- CreateIndex
CREATE INDEX "students_current_level_id_status_idx" ON "students"("current_level_id", "status");

-- CreateIndex
CREATE INDEX "students_current_programme_id_idx" ON "students"("current_programme_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_guardians_student_id_guardian_user_id_key" ON "student_guardians"("student_id", "guardian_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "link_codes_code_hash_key" ON "link_codes"("code_hash");

-- CreateIndex
CREATE INDEX "guardian_link_requests_status_created_at_idx" ON "guardian_link_requests"("status", "created_at");

-- CreateIndex
CREATE INDEX "guardian_link_requests_requester_user_id_idx" ON "guardian_link_requests"("requester_user_id");

-- AddForeignKey
ALTER TABLE "settings" ADD CONSTRAINT "settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "faculties" ADD CONSTRAINT "faculties_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "faculties" ADD CONSTRAINT "faculties_dean_user_id_fkey" FOREIGN KEY ("dean_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_faculty_id_level_id_fkey" FOREIGN KEY ("faculty_id", "level_id") REFERENCES "faculties"("id", "level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_head_user_id_fkey" FOREIGN KEY ("head_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programmes" ADD CONSTRAINT "programmes_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "programmes" ADD CONSTRAINT "programmes_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "year_groups" ADD CONSTRAINT "year_groups_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_profiles" ADD CONSTRAINT "staff_profiles_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_contact_visibility" ADD CONSTRAINT "staff_contact_visibility_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "staff_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_contact_visibility" ADD CONSTRAINT "staff_contact_visibility_admin_restricted_by_fkey" FOREIGN KEY ("admin_restricted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staff_contact_visibility" ADD CONSTRAINT "staff_contact_visibility_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "students" ADD CONSTRAINT "students_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "students" ADD CONSTRAINT "students_current_level_id_fkey" FOREIGN KEY ("current_level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "students" ADD CONSTRAINT "students_current_programme_id_fkey" FOREIGN KEY ("current_programme_id") REFERENCES "programmes"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_guardians" ADD CONSTRAINT "student_guardians_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_guardians" ADD CONSTRAINT "student_guardians_guardian_user_id_fkey" FOREIGN KEY ("guardian_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_guardians" ADD CONSTRAINT "student_guardians_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_guardians" ADD CONSTRAINT "student_guardians_revoked_by_fkey" FOREIGN KEY ("revoked_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "link_codes" ADD CONSTRAINT "link_codes_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "link_codes" ADD CONSTRAINT "link_codes_issued_by_fkey" FOREIGN KEY ("issued_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "link_codes" ADD CONSTRAINT "link_codes_redeemed_by_fkey" FOREIGN KEY ("redeemed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "guardian_link_requests" ADD CONSTRAINT "guardian_link_requests_requester_user_id_fkey" FOREIGN KEY ("requester_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "guardian_link_requests" ADD CONSTRAINT "guardian_link_requests_resolved_student_id_fkey" FOREIGN KEY ("resolved_student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "guardian_link_requests" ADD CONSTRAINT "guardian_link_requests_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
