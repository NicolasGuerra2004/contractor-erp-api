import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { User } from '../src/auth/entities/user.entity';
import { configureApi } from '../src/config/api.config';
import { AuditHardening1797280876087 } from '../src/database/migrations/1797280876087-AuditHardening';
import { InitialSchema1797278184130 } from '../src/database/migrations/1797278184130-InitialSchema';
import source from '../src/config/typeorm.config';

describe('JWT session versioning (e2e)', () => {
  const database = 'erp_sessions_' + randomUUID().replaceAll('-', '');
  const email = 'session-user@example.com';
  const password = 'CurrentPassword123';
  const newPassword = 'NewPassword123';
  const prefix = '/api/v1';
  if (source.options.type !== 'postgres')
    throw new Error('PostgreSQL required');
  const server = new DataSource({
    ...source.options,
    database: 'postgres',
    entities: [],
    migrations: [],
    installExtensions: false,
  });
  const legacyDb = new DataSource({
    ...source.options,
    database,
    migrations: [
      InitialSchema1797278184130,
      AuditHardening1797280876087,
    ],
  });
  const db = new DataSource({ ...source.options, database });
  let created = false;
  let app: INestApplication<App>;
  let api: ReturnType<typeof request>;
  let jwtService: JwtService;
  let userId: string;

  beforeAll(async () => {
    await server.initialize();
    await server.query(`CREATE DATABASE "${database}"`);
    created = true;

    await legacyDb.initialize();
    await legacyDb.runMigrations();
    await legacyDb.query(
      `INSERT INTO "users" ("email", "password", "full_name") VALUES ($1, $2, $3)`,
      [email, await bcrypt.hash(password, 10), 'Session Test User'],
    );
    await legacyDb.destroy();

    await db.initialize();
    await db.runMigrations();
    const user = await db
      .getRepository(User)
      .findOneByOrFail({ email });
    userId = user.id;
    expect(user.session_version).toBe(0);

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(getDataSourceToken())
      .useValue(db)
      .compile();
    app = moduleFixture.createNestApplication();
    configureApi(app);
    await app.init();
    api = request(app.getHttpServer());
    jwtService = app.get(JwtService);
  }, 30000);

  afterAll(async () => {
    try {
      await app?.close();
      if (legacyDb.isInitialized) await legacyDb.destroy();
      if (db.isInitialized) await db.destroy();
      if (created) await server.query(`DROP DATABASE "${database}"`);
    } finally {
      if (server.isInitialized) await server.destroy();
    }
  }, 15000);

  it('preserves pre-migration users and initializes their session version to zero', async () => {
    const user = await db.getRepository(User).findOneByOrFail({ id: userId });
    expect(user).toMatchObject({
      email,
      full_name: 'Session Test User',
      session_version: 0,
    });
  });

  it('invalidates old sessions after password changes and handles concurrent status checks', async () => {
    const authPath = prefix + '/auth';
    const checkStatusPath = authPath + '/check-status';
    const { body: login } = await api
      .post(authPath + '/login')
      .send({ email, password })
      .expect(201);
    expect(login.session_version).toBe(0);

    const firstToken = login.token as string;
    const secondToken = jwtService.sign({
      id: userId,
      session_version: 0,
    });
    const firstAuthorization = 'Bearer ' + firstToken;
    const secondAuthorization = 'Bearer ' + secondToken;

    await api
      .get(prefix + '/clients')
      .set('Authorization', firstAuthorization)
      .expect(200);
    const { body: status } = await api
      .get(checkStatusPath)
      .set('Authorization', firstAuthorization)
      .expect(200);
    expect(status.session_version).toBe(0);

    await api
      .patch(authPath + '/change-password')
      .set('Authorization', firstAuthorization)
      .send({ currentPassword: password, newPassword })
      .expect(200);

    await api
      .get(prefix + '/clients')
      .set('Authorization', firstAuthorization)
      .expect(401);
    await api
      .get(prefix + '/clients')
      .set('Authorization', secondAuthorization)
      .expect(401);
    await api.get(checkStatusPath).set('Authorization', firstAuthorization).expect(401);
    await api.get(checkStatusPath).set('Authorization', secondAuthorization).expect(401);
    await api
      .get(checkStatusPath)
      .set(
        'Authorization',
        'Bearer ' + jwtService.sign({ id: userId }),
      )
      .expect(401);
    await api
      .post(authPath + '/login')
      .send({ email, password })
      .expect(401);

    const { body: newLogin } = await api
      .post(authPath + '/login')
      .send({ email, password: newPassword })
      .expect(201);
    expect(newLogin.session_version).toBe(1);

    await api
      .patch(authPath + '/change-password')
      .set('Authorization', 'Bearer ' + newLogin.token)
      .send({ currentPassword: 'IncorrectPassword123', newPassword: 'OtherPassword123' })
      .expect(401);
    const unchanged = await db
      .getRepository(User)
      .findOneByOrFail({ id: userId });
    expect(unchanged.session_version).toBe(1);
    await api
      .get(checkStatusPath)
      .set('Authorization', 'Bearer ' + newLogin.token)
      .expect(200);

    const concurrentCheck = api
      .get(checkStatusPath)
      .set('Authorization', 'Bearer ' + newLogin.token);
    const concurrentChange = api
      .patch(authPath + '/change-password')
      .set('Authorization', 'Bearer ' + newLogin.token)
      .send({ currentPassword: newPassword, newPassword: 'ConcurrentPass123' });
    const [changed, checked] = await Promise.all([
      concurrentChange,
      concurrentCheck,
    ]);

    expect(changed.status).toBe(200);
    expect([200, 401]).toContain(checked.status);
    expect(
      (await db.getRepository(User).findOneByOrFail({ id: userId }))
        .session_version,
    ).toBe(2);
    await api
      .get(checkStatusPath)
      .set('Authorization', 'Bearer ' + newLogin.token)
      .expect(401);
    if (checked.status === 200) {
      await api
        .get(checkStatusPath)
        .set('Authorization', 'Bearer ' + checked.body.token)
        .expect(401);
    }
  });
});
