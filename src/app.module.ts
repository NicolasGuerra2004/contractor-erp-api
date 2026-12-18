import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module';
import { ClientsModule } from './clients/clients.module';
import { CommonModule } from './common/common.module';
import { envValidationSchema } from './config/env.validation';
import { localOnly } from './config/environment-guard';
import { postgresSsl } from './config/postgres-ssl';
import { DebtsModule } from './debts/debts.module';
import { FilesModule } from './files/files.module';
import { InvoicesModule } from './invoices/invoices.module';
import { MaterialsModule } from './materials/materials.module';
import { ProjectsModule } from './projects/projects.module';
import { ReportsModule } from './reports/reports.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile:
        localOnly() ||
        process.env.NODE_ENV === 'production' ||
        process.env.ERP_RESTORE_TEST === '1',
      validationSchema: envValidationSchema,
    }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }]),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres',
        host: configService.getOrThrow<string>('DB_HOST'),
        port: configService.get<number>('DB_PORT', 5432),
        database: configService.getOrThrow<string>('DB_NAME'),
        username: configService.getOrThrow<string>('DB_USERNAME'),
        password: configService.getOrThrow<string>('DB_PASSWORD'),
        ssl: postgresSsl(
          configService.get<boolean>('DB_SSL'),
          configService.get<string>('DB_SSL_CA'),
          configService.get<string>('NODE_ENV'),
        ),
        autoLoadEntities: true,
        synchronize: false,
        migrationsRun: false,
        installExtensions: false,
      }),
    }),
    CommonModule,
    AuthModule,
    ClientsModule,
    ProjectsModule,
    MaterialsModule,
    InvoicesModule,
    DebtsModule,
    ReportsModule,
    FilesModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
