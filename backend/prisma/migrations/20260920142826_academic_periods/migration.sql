-- CreateEnum
CREATE TYPE "period_kind" AS ENUM ('REGULAR', 'SUMMER');

-- CreateEnum
CREATE TYPE "period_status" AS ENUM ('PLANNED', 'OPEN', 'MARKS_ENTRY_CLOSED', 'CLOSED');

-- CreateTable
CREATE TABLE "academic_periods" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "level_id" UUID NOT NULL,
    "period_type" "period_type" NOT NULL,
    "kind" "period_kind" NOT NULL DEFAULT 'REGULAR',
    "sequence" SMALLINT NOT NULL,
    "name" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "registration_opens_at" TIMESTAMPTZ(6),
    "registration_closes_at" TIMESTAMPTZ(6),
    "marks_entry_deadline" TIMESTAMPTZ(6),
    "next_period_starts_on" DATE,
    "status" "period_status" NOT NULL DEFAULT 'PLANNED',

    CONSTRAINT "academic_periods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "academic_periods_status_idx" ON "academic_periods"("status");

-- CreateIndex
CREATE UNIQUE INDEX "academic_periods_academic_year_id_level_id_sequence_key" ON "academic_periods"("academic_year_id", "level_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "academic_periods_id_level_id_period_type_key" ON "academic_periods"("id", "level_id", "period_type");

-- AddForeignKey
ALTER TABLE "academic_periods" ADD CONSTRAINT "academic_periods_academic_year_id_fkey" FOREIGN KEY ("academic_year_id") REFERENCES "academic_years"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "academic_periods" ADD CONSTRAINT "academic_periods_level_id_period_type_fkey" FOREIGN KEY ("level_id", "period_type") REFERENCES "levels"("id", "period_type") ON DELETE RESTRICT ON UPDATE RESTRICT;
