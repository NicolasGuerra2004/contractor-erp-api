import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { DebtsController } from './debts.controller';
import { DebtsService } from './debts.service';
import { Debt } from './entities/debt.entity';

@Module({
  imports: [TypeOrmModule.forFeature([Debt]), AuthModule],
  controllers: [DebtsController],
  providers: [DebtsService],
  exports: [DebtsService, TypeOrmModule],
})
export class DebtsModule {}