-- CreateEnum
CREATE TYPE "offering_teacher_role" AS ENUM ('LEAD', 'CO_TEACHER', 'ASSISTANT');

-- CreateTable
CREATE TABLE "course_offering_teachers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "course_offering_id" UUID NOT NULL,
    "teacher_user_id" UUID NOT NULL,
    "role" "offering_teacher_role" NOT NULL DEFAULT 'LEAD',
    "can_enter_marks" BOOLEAN NOT NULL DEFAULT true,
    "assigned_by" UUID NOT NULL,
    "unassigned_at" TIMESTAMPTZ(6),

    CONSTRAINT "course_offering_teachers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "course_offering_teachers_course_offering_id_idx" ON "course_offering_teachers"("course_offering_id");

-- AddForeignKey
ALTER TABLE "course_offering_teachers" ADD CONSTRAINT "course_offering_teachers_course_offering_id_fkey" FOREIGN KEY ("course_offering_id") REFERENCES "course_offerings"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_offering_teachers" ADD CONSTRAINT "course_offering_teachers_teacher_user_id_fkey" FOREIGN KEY ("teacher_user_id") REFERENCES "staff_profiles"("user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "course_offering_teachers" ADD CONSTRAINT "course_offering_teachers_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
