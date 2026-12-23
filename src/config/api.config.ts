import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

import { clientVersionGate } from './client-version';

export function configureApi(app: INestApplication) {
  app.setGlobalPrefix('api/v1');
  app.use('/api/v1', (req: Request, res: Response, next: NextFunction) => {
    const id = randomUUID();
    const start = performance.now();
    res.setHeader('X-Request-Id', id);
    res.once('close', () => {
      const duration_ms = Math.round(performance.now() - start);
      const status = res.writableFinished ? res.statusCode : 'aborted';
      if (status === 'aborted' || status >= 400 || duration_ms >= 1500)
        Logger.warn({ id, method: req.method, status, duration_ms }, 'Request');
    });
    next();
  });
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
