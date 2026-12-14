import { envValidationSchema } from './env.validation';

describe('Environment validation', () => {
  const baseEnv = {
    DB_HOST: 'localhost',
    DB_NAME: 'test',
    DB_USERNAME: 'test',
    DB_PASSWORD: 'test',
    ADMIN_EMAIL: 'admin@example.com',
    ADMIN_PASSWORD: 'valid-password',
    JWT_SECRET: 's'.repeat(32),
  };

  it.each([
    { JWT_SECRET: 's'.repeat(31) },
    { ADMIN_PASSWORD: 's'.repeat(7) },
    { SWAGGER_ENABLED: 'invalid' },
  ])('rejects invalid settings %j', (override) => {
    expect(
      envValidationSchema.validate({ ...baseEnv, ...override }).error,
    ).toBeDefined();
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
