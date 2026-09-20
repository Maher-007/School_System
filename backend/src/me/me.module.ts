import { Module } from '@nestjs/common';
import { ChildrenRepository } from './children.repository';
import { MeController } from './me.controller';
import { MeRepository } from './me.repository';

@Module({
  controllers: [MeController],
  providers: [MeRepository, ChildrenRepository],
  exports: [MeRepository, ChildrenRepository],
})
export class MeModule {}
