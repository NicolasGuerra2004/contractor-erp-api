import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { User } from '../entities/user.entity';
import { JwtPayload } from '../interfaces/jwt-payload.interface';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy', () => {
  const userRepository = { findOneBy: jest.fn() };
  let strategy: JwtStrategy;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        JwtStrategy,
        { provide: getRepositoryToken(User), useValue: userRepository },
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'test-secret' },
        },
      ],
    }).compile();
    strategy = module.get(JwtStrategy);
  });

  it('rejects a token without a numeric session version', async () => {
    const payload = JSON.parse('{"id":"user-id"}') as JwtPayload;

    await expect(strategy.validate(payload)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(userRepository.findOneBy).not.toHaveBeenCalled();
  });

  it('rejects tokens with a stale session version', async () => {
    userRepository.findOneBy.mockResolvedValue({
      id: 'user-id',
      session_version: 3,
      is_active: true,
    });

    await expect(
      strategy.validate({ id: 'user-id', session_version: 2 }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('accepts tokens with the current session version', async () => {
    const user = { id: 'user-id', session_version: 3, is_active: true };
    userRepository.findOneBy.mockResolvedValue(user);

    await expect(
      strategy.validate({ id: 'user-id', session_version: 3 }),
    ).resolves.toBe(user);
  });
});
