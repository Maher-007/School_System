import { Module } from '@nestjs/common';
import { AcademicPeriodsController } from './academic-periods.controller';
import { AcademicPeriodsRepository } from './academic-periods.repository';
import { AcademicYearsController } from './academic-years.controller';
import { AcademicYearsRepository } from './academic-years.repository';

/**
 * Academic structure: years now, with periods, courses, class groups and
 * enrollments following in that order.
 */
@Module({
  controllers: [AcademicYearsController, AcademicPeriodsController],
  providers: [AcademicYearsRepository, AcademicPeriodsRepository],
  exports: [AcademicYearsRepository, AcademicPeriodsRepository],
})
export class AcademicModule {}
