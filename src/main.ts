import { ConsoleLogger, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { configureApi } from './config/api.config';

// Driver errors and stack traces can contain usernames, SQL values or signed requests.
class ProductionLogger extends ConsoleLogger {
  override error(message: unknown, ...params: unknown[]) {
    const context = params.at(-1);
    const source =
      typeof context === 'string' && /^[A-Za-z]+$/.test(context)
        ? context
        : 'API';
    const reason =
      typeof message === 'string' &&
      message.startsWith('Unable to connect to the database')
        ? 'PostgreSQL connection failed'
        : 'Operation failed';
    super.error(reason, source);
  }
}

const production = process.env.NODE_ENV === 'production';

async function bootstrap() {
  const app = await NestFactory.create(
    AppModule,
    production ? { logger: new ProductionLogger() } : {},
  );
  app.enableShutdownHooks();
  const logger = new Logger('Bootstrap');
  const configService = app.get(ConfigService);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  const rawOrigins = configService.get<string>('CORS_ORIGINS', '');
  const allowedOrigins = rawOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
  });

  configureApi(app);

  const port = configService.get<number>('PORT', 3000);
  if (
    configService.get('NODE_ENV') !== 'production' &&
    configService.get<boolean>('SWAGGER_ENABLED')
  ) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Contractor ERP API')
      .setDescription(
        'API REST para gestión de proyectos, presupuestos, compras, facturación SII, cobranzas y documentos.',
      )
      .setVersion('1.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
    logger.log(`Swagger docs available at http://localhost:${port}/api/docs`);
  }

  await app.listen(port, '0.0.0.0');
  logger.log(`App running on port ${port}`);
}
void bootstrap().catch((error: unknown) => {
  if (!production) throw error;
  console.error(
    'API startup failed. Check configuration, PostgreSQL schema, TLS and B2 bucket access.',
  );
  process.exit(1);
});
