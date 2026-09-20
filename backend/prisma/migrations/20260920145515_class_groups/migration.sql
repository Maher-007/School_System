-- CreateTable
CREATE TABLE "class_groups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "academic_year_id" UUID NOT NULL,
    "level_id" UUID NOT NULL,
    "year_group_id" UUID NOT NULL,
    "programme_id" UUID,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "class_teacher_user_id" UUID,
    "capacity" INTEGER,

    CONSTRAINT "class_groups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "class_groups_class_teacher_user_id_idx" ON "class_groups"("class_teacher_user_id");

-- CreateIndex
CREATE INDEX "class_groups_level_id_academic_year_id_idx" ON "class_groups"("level_id", "academic_year_id");

-- CreateIndex
CREATE UNIQUE INDEX "class_groups_academic_year_id_code_key" ON "class_groups"("academic_year_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "class_groups_id_academic_year_id_key" ON "class_groups"("id", "academic_year_id");

-- CreateIndex
CREATE UNIQUE INDEX "class_groups_id_level_id_key" ON "class_groups"("id", "level_id");

-- AddForeignKey
ALTER TABLE "class_groups" ADD CONSTRAINT "class_groups_academic_year_id_fkey" FOREIGN KEY ("academic_year_id") REFERENCES "academic_years"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "class_groups" ADD CONSTRAINT "class_groups_year_group_id_level_id_fkey" FOREIGN KEY ("year_group_id", "level_id") REFERENCES "year_groups"("id", "level_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "class_groups" ADD CONSTRAINT "class_groups_programme_id_fkey" FOREIGN KEY ("programme_id") REFERENCES "programmes"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "class_groups" ADD CONSTRAINT "class_groups_class_teacher_user_id_fkey" FOREIGN KEY ("class_teacher_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
