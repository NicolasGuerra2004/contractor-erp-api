import { ConsoleLogger, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

  // Existing local env files may only list the old HTTP WebView2 origin.
  if (
    !production &&
    allowedOrigins.includes('http://tauri.localhost') &&
    !allowedOrigins.includes('https://tauri.localhost')
  ) {
    allowedOrigins.push('https://tauri.localhost');
  }
  app.enableCors({
    origin: allowedOrigins,
    exposedHeaders: ['X-Request-Id'],
    credentials: true,
  });

  configureApi(app);

  const port = configService.get<number>('PORT', 3000);
  const host = production ? '0.0.0.0' : '127.0.0.1';
  if (
    configService.get('NODE_ENV') !== 'production' &&
    configService.get<boolean>('SWAGGER_ENABLED')
  ) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Contractor ERP API')
      .setDescription(
        'API REST para gestión de proyectos, presupuestos, compras, facturación SII, cobranzas y documentos.',
      )
      .setVersion(
        JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8'))
          .version,
      )
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
    logger.log(`Swagger docs available at http://localhost:${port}/api/docs`);
  }

  await app.listen(port, host);
  logger.log(`App running on port ${port}`);
}
void bootstrap().catch((error: unknown) => {
  if (!production) throw error;
  console.error(
    'API startup failed. Check configuration, PostgreSQL schema, TLS and B2 bucket access.',
  );
  process.exit(1);
});
