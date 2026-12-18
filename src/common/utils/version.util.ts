import { BadRequestException, ConflictException } from '@nestjs/common';
import { parsePositiveInt } from './parse-positive-int.util';

export function parseExpectedVersion(input: unknown): number {
  const version = typeof input === 'string' ? parsePositiveInt(input) : null;
  if (version === null) {
    throw new BadRequestException(
      'expected_version must be a positive integer',
    );
  }
  return version;
}

export function versionConflict(): never {
  throw new ConflictException({
    statusCode: 409,
    error: 'Conflict',
    code: 'VERSION_CONFLICT',
    message: 'Record has changed. Reload it before retrying.',
  });
}

export function checkVersion(current: number, expected: number) {
  if (current !== expected) versionConflict();
}

export function checkVersionedWrite(result: { affected?: number | null }) {
  if (result.affected !== 1) versionConflict();
}
