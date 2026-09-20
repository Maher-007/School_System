import { Module } from '@nestjs/common';
import { AttendanceController } from './attendance.controller';
import { AttendanceRepository } from './attendance.repository';

@Module({
  controllers: [AttendanceController],
  providers: [AttendanceRepository],
  exports: [AttendanceRepository],
})
export class AttendanceModule {}
