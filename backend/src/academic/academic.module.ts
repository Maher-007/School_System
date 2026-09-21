import { Module } from '@nestjs/common';
import { AcademicPeriodsController } from './academic-periods.controller';
import { AcademicPeriodsRepository } from './academic-periods.repository';
import { AcademicYearsController } from './academic-years.controller';
import { AcademicYearsRepository } from './academic-years.repository';
import { ClassGroupsController } from './class-groups.controller';
import { ClassGroupsRepository } from './class-groups.repository';
import { CoursesController } from './courses.controller';
import { CoursesRepository } from './courses.repository';
import { OperationsController } from './operations.controller';
import { OperationsRepository } from './operations.repository';

/**
 * Academic structure, and the operational surface on top of it: levels,
 * offerings, teacher assignments, enrolments and pupils.
 */
@Module({
  controllers: [
    AcademicYearsController,
    AcademicPeriodsController,
    CoursesController,
    ClassGroupsController,
    OperationsController,
  ],
  providers: [
    AcademicYearsRepository,
    AcademicPeriodsRepository,
    CoursesRepository,
    ClassGroupsRepository,
    OperationsRepository,
  ],
  exports: [
    AcademicYearsRepository,
    AcademicPeriodsRepository,
    CoursesRepository,
    ClassGroupsRepository,
    OperationsRepository,
  ],
})
export class AcademicModule {}
