import { Module } from '@nestjs/common';
import { AcademicPeriodsController } from './academic-periods.controller';
import { AcademicPeriodsRepository } from './academic-periods.repository';
import { AcademicYearsController } from './academic-years.controller';
import { AcademicYearsRepository } from './academic-years.repository';
import { CoursesController } from './courses.controller';
import { CoursesRepository } from './courses.repository';

/**
 * Academic structure: years now, with periods, courses, class groups and
 * enrollments following in that order.
 */
@Module({
  controllers: [AcademicYearsController, AcademicPeriodsController, CoursesController],
  providers: [AcademicYearsRepository, AcademicPeriodsRepository, CoursesRepository],
  exports: [AcademicYearsRepository, AcademicPeriodsRepository, CoursesRepository],
})
export class AcademicModule {}
