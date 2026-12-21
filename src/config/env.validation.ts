import * as Joi from 'joi';
import { maxLength, minLength } from 'class-validator';

const productionSecret = Joi.string()
  .invalid(
    'changeme',
    'admin123',
    'super_secret_jwt_key_change_this_in_production_2026',
    'local-development-secret-change-before-deploy',
    'ChangeMe123!',
  )
  .insensitive();

function requiredSecret(minLength: number) {
  return Joi.string()
    .min(minLength)
    .required()
    .when('NODE_ENV', {
      is: Joi.valid('development', 'test'),
      otherwise: productionSecret,
    });
}

function productionSetting(schema = Joi.string()) {
  return Joi.when('NODE_ENV', {
    is: Joi.valid('development', 'test'),
    otherwise: schema.required(),
  });
}

export const envValidationSchema = Joi.object({
  PORT: Joi.number().port().default(3000),
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().port().default(5432),
  DB_NAME: Joi.string().required(),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_SSL: Joi.boolean()
    .default(false)
    .when('NODE_ENV', {
      is: Joi.valid('development', 'test'),
      otherwise: Joi.valid(true).required(),
    }),
  DB_SSL_CA: Joi.string().allow('').optional(),
  B2_BUCKET: productionSetting(Joi.string().pattern(/^[a-zA-Z0-9-]{6,63}$/)),
  B2_ENDPOINT: productionSetting(
    Joi.string().pattern(/^https:\/\/s3\.[a-z0-9-]+\.backblazeb2\.com\/?$/),
  ),
  B2_REGION: productionSetting(Joi.string().pattern(/^[a-z0-9-]+$/)),
  B2_KEY_ID: productionSetting(),
  B2_APPLICATION_KEY: productionSetting(),
  JWT_SECRET: requiredSecret(32),
  ADMIN_NAME: Joi.string().default('System Admin'),
  ADMIN_EMAIL: Joi.string().email().required(),
  ADMIN_PASSWORD: requiredSecret(6)
    .when('NODE_ENV', {
      is: Joi.valid('development', 'test'),
      otherwise: Joi.optional(),
    })
    .custom((value: string, helpers) => {
      // Same Unicode length checks as LoginUserDto.
      if (!minLength(value, 6))
        return helpers.error('string.min', { limit: 6 });
      if (!maxLength(value, 50))
        return helpers.error('string.max', { limit: 50 });
      return value;
    }),
  SWAGGER_ENABLED: Joi.boolean().default(
    (env: { NODE_ENV: string }) => env.NODE_ENV !== 'production',
  ),
  CORS_ORIGINS: Joi.string().default(
    'http://localhost:5173,http://localhost:1420,tauri://localhost,http://tauri.localhost,https://tauri.localhost',
  ),
});
