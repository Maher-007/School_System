import { Module } from '@nestjs/common';
import { AcademicYearsController } from './academic-years.controller';
import { AcademicYearsRepository } from './academic-years.repository';

/**
 * Academic structure: years now, with periods, courses, class groups and
 * enrollments following in that order.
 */
@Module({
  controllers: [AcademicYearsController],
  providers: [AcademicYearsRepository],
  exports: [AcademicYearsRepository],
})
export class AcademicModule {}
