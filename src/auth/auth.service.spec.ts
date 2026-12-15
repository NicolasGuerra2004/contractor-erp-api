import { UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { DataSource } from 'typeorm';
import { User } from './entities/user.entity';
import { AuthService } from './auth.service';

describe('AuthService', () => {
  const user = {
    id: 'user-id',
    password: '',
    session_version: 4,
  };
  const transactionRepository = {
    findOne: jest.fn(),
    save: jest.fn(),
  };
  const manager = {
    getRepository: jest.fn().mockReturnValue(transactionRepository),
  };
  const dataSource = {
    transaction: jest.fn((operation) => operation(manager)),
  };
  let service: AuthService;

  beforeEach(async () => {
    jest.clearAllMocks();
    user.session_version = 4;
    user.password = await bcrypt.hash('CurrentPassword123', 10);
    transactionRepository.findOne.mockResolvedValue(user);
    transactionRepository.save.mockImplementation(async (value) => value);

    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: getRepositoryToken(User), useValue: {} },
        { provide: JwtService, useValue: {} },
        { provide: ConfigService, useValue: {} },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();

    service = module.get(AuthService);
  });

  it('updates the password and session version under a write lock', async () => {
    await service.changePassword('user-id', {
      currentPassword: 'CurrentPassword123',
      newPassword: 'NewPassword123',
    });

    expect(transactionRepository.findOne).toHaveBeenCalledWith({
      where: { id: 'user-id', is_active: true },
      select: {
        id: true,
        email: true,
        password: true,
        session_version: true,
      },
      lock: { mode: 'pessimistic_write' },
    });
    expect(user.session_version).toBe(5);
    expect(await bcrypt.compare('NewPassword123', user.password)).toBe(true);
    expect(transactionRepository.save).toHaveBeenCalledWith(user);
  });

  it('leaves the password and session version unchanged for a wrong password', async () => {
    const originalPassword = user.password;

    await expect(
      service.changePassword('user-id', {
        currentPassword: 'IncorrectPassword123',
        newPassword: 'NewPassword123',
      }),
    ).rejects.toThrow(UnauthorizedException);

    expect(user.password).toBe(originalPassword);
    expect(user.session_version).toBe(4);
    expect(transactionRepository.save).not.toHaveBeenCalled();
  });
});
