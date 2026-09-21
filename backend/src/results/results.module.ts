import { Module } from '@nestjs/common';
import { AssessmentRepository } from './assessment.repository';
import { MarksRepository } from './marks.repository';
import { ResultsController } from './results.controller';

@Module({
  controllers: [ResultsController],
  providers: [MarksRepository, AssessmentRepository],
  exports: [MarksRepository],
})
export class ResultsModule {}
