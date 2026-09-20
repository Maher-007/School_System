-- CreateEnum
CREATE TYPE "room_type" AS ENUM ('CLASSROOM', 'LECTURE_HALL', 'SCIENCE_LAB', 'ICT_LAB', 'LIBRARY', 'AUDITORIUM', 'WORKSHOP', 'SPORTS_FACILITY', 'EXAM_HALL', 'OTHER');

-- CreateTable
CREATE TABLE "courses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "level_id" UUID NOT NULL,
    "period_type" "period_type" NOT NULL,
    "department_id" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "short_name" TEXT,
    "description" TEXT,
    "is_core" BOOLEAN NOT NULL DEFAULT false,
    "default_credit_hours" DECIMAL(3,1),
    "default_periods_per_week" SMALLINT NOT NULL,
    "default_session_length" SMALLINT NOT NULL DEFAULT 1,
    "required_room_type" "room_type",
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "courses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courses_level_id_is_active_idx" ON "courses"("level_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "courses_level_id_code_key" ON "courses"("level_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "courses_id_level_id_key" ON "courses"("id", "level_id");

-- AddForeignKey
ALTER TABLE "courses" ADD CONSTRAINT "courses_level_id_period_type_fkey" FOREIGN KEY ("level_id", "period_type") REFERENCES "levels"("id", "period_type") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "courses" ADD CONSTRAINT "courses_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
