import { INestApplication, ValidationPipe } from '@nestjs/common';

import { clientVersionGate } from './client-version';

export function configureApi(app: INestApplication) {
  app.setGlobalPrefix('api/v1');
  const minimum = process.env.ERP_MIN_CLIENT_VERSION;
  if (minimum) app.use('/api/v1', clientVersionGate(minimum));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
}
