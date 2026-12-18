import { envValidationSchema } from './env.validation';
import { postgresSsl } from './postgres-ssl';
import { B2DocumentStorage, createDocumentStorage } from '../files/b2-storage';
import { LocalDocumentStorage } from '../files/document-storage';

describe('Environment validation', () => {
  const baseEnv = {
    DB_HOST: 'localhost',
    DB_SSL: 'true',
    B2_BUCKET: 'test-bucket',
    B2_ENDPOINT: 'https://s3.us-west-004.backblazeb2.com',
    B2_REGION: 'us-west-004',
    B2_KEY_ID: 'test-only',
    B2_APPLICATION_KEY: 'test-only',
    DB_NAME: 'test',
    DB_USERNAME: 'test',
    DB_PASSWORD: 'test',
    ADMIN_EMAIL: 'admin@example.com',
    ADMIN_PASSWORD: 'valid-password',
    JWT_SECRET: 's'.repeat(32),
  };

  it.each([
    { JWT_SECRET: 's'.repeat(31) },
    { ADMIN_PASSWORD: 's'.repeat(5) },
    { ADMIN_PASSWORD: '🔐'.repeat(3) },
    { ADMIN_PASSWORD: 's'.repeat(51) },
    { DB_SSL: 'invalid' },
    { SWAGGER_ENABLED: 'invalid' },
  ])('rejects invalid settings %j', (override) => {
    expect(
      envValidationSchema.validate({ ...baseEnv, ...override }).error,
    ).toBeDefined();
  });

  it.each([6, 50])('allows administrator passwords of length %i', (length) => {
    expect(
      envValidationSchema.validate({
        ...baseEnv,
        ADMIN_PASSWORD: 'S'.repeat(length),
      }).error,
    ).toBeUndefined();
  });

  it('only permits omission of the bootstrap password in production', () => {
    const env = { ...baseEnv, ADMIN_PASSWORD: undefined };
    expect(envValidationSchema.validate(env).error).toBeDefined();
    expect(
      envValidationSchema.validate({ ...env, NODE_ENV: 'production' }).error,
    ).toBeUndefined();
  });

  it('requires verification for both CLI and runtime TLS connections', () => {
    expect(postgresSsl()).toBe(false);
    expect(postgresSsl('false')).toBe(false);
    expect(postgresSsl('true')).toEqual({ rejectUnauthorized: true });
    expect(postgresSsl(true, 'line1\\nline2')).toEqual({
      rejectUnauthorized: true,
      ca: 'line1\nline2',
    });
    expect(() => postgresSsl('typo')).toThrow();
    expect(() => postgresSsl(false, undefined, 'production')).toThrow();
  });

  it.each([
    { DB_SSL: 'false' },
    { DB_SSL: undefined },
    { B2_BUCKET: undefined },
    { B2_ENDPOINT: 'http://s3.us-west-004.backblazeb2.com' },
    { B2_ENDPOINT: 'https://storage.example.com' },
    { B2_REGION: '' },
    { B2_KEY_ID: undefined },
    { B2_APPLICATION_KEY: '' },
  ])('requires TLS and B2 in production with %j', (override) => {
    expect(
      envValidationSchema.validate({
        ...baseEnv,
        NODE_ENV: 'production',
        ...override,
      }).error,
    ).toBeDefined();
  });

  it('keeps local storage for development and refuses inconsistent B2 settings in production', () => {
    expect(createDocumentStorage({ NODE_ENV: 'development' })).toBeInstanceOf(
      LocalDocumentStorage,
    );
    const env = { ...baseEnv, NODE_ENV: 'production' };
    expect(() =>
      createDocumentStorage({ ...env, B2_REGION: 'other' }),
    ).toThrow();
    expect(() => createDocumentStorage({ ...env, B2_KEY_ID: '' })).toThrow();
    const storage = createDocumentStorage(env);
    expect(storage).toBeInstanceOf(B2DocumentStorage);
    if (storage instanceof B2DocumentStorage) storage.onModuleDestroy();
  });

  it.each([
    'changeme',
    'admin123',
    'super_secret_jwt_key_change_this_in_production_2026',
    'local-development-secret-change-before-deploy',
    'ChangeMe123!',
  ])('rejects %s as a production secret', (example) => {
    for (const key of ['ADMIN_PASSWORD', 'JWT_SECRET']) {
      const result = envValidationSchema.validate({
        ...baseEnv,
        NODE_ENV: 'production',
        [key]: example,
      });
      expect(result.error?.details[0].path).toEqual([key]);
    }
  });

  it.each([
    [{}, true],
    [{ NODE_ENV: 'test' }, true],
    [{ NODE_ENV: 'production' }, false],
    [{ NODE_ENV: 'production', SWAGGER_ENABLED: 'true' }, true],
    [{ NODE_ENV: 'development', SWAGGER_ENABLED: 'false' }, false],
  ] as const)('sets Swagger correctly with %j', (override, enabled) => {
    const result = envValidationSchema.validate({ ...baseEnv, ...override });
    expect(result.error).toBeUndefined();
    expect(result.value.SWAGGER_ENABLED).toBe(enabled);
  });
});
