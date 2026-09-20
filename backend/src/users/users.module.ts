import { Module } from '@nestjs/common';
import { CursorService } from '../common/pagination/cursor.service';
import { UsersController } from './users.controller';
import { UsersRepository } from './users.repository';

@Module({
  controllers: [UsersController],
  providers: [UsersRepository, CursorService],
  exports: [UsersRepository],
})
export class UsersModule {}
