import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import * as bcrypt from 'bcrypt';
import { DataSource, Repository } from 'typeorm';
import { ChangePasswordDto } from './dto/change-password.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { LoginUserDto } from './dto/login-user.dto';
import { User } from './entities/user.entity';
import { ValidRoles } from './enums/valid-roles.enum';
import { JwtPayload } from './interfaces/jwt-payload.interface';

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger('AuthService');

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
  ) {}

  async onModuleInit() {
    await this.seedInitialAdmin();
  }

  private async seedInitialAdmin() {
    if (await this.userRepository.count()) return;
    if (this.configService.get<string>('NODE_ENV') === 'production') {
      throw new Error(
        'No hay usuarios en producción. Se requiere el alta inicial autorizada.',
      );
    }

    const adminEmail = this.configService.get<string>('ADMIN_EMAIL');
    const adminPassword = this.configService.get<string>('ADMIN_PASSWORD');
    const adminName =
      this.configService.get<string>('ADMIN_NAME') ?? 'System Admin';

    if (!adminEmail || !adminPassword) {
      this.logger.warn(
        'ADMIN_EMAIL or ADMIN_PASSWORD not set in .env; skipping initial admin seed',
      );
      return;
    }

    const adminUser = this.userRepository.create({
      email: adminEmail,
      password: await bcrypt.hash(adminPassword, 10),
      full_name: adminName,
      roles: [ValidRoles.ADMIN],
      session_version: 0,
    });

    await this.userRepository.save(adminUser);
    this.logger.log('Initial admin user created');
  }

  async create(createUserDto: CreateUserDto) {
    try {
      const { password, roles, ...userData } = createUserDto;

      const user = this.userRepository.create({
        ...userData,
        password: await bcrypt.hash(password, 10),
        roles: roles?.length ? roles : [ValidRoles.USER],
        session_version: 0,
      });

      await this.userRepository.save(user);
      const { password: _, ...userWithoutPassword } = user;

      return {
        ...userWithoutPassword,
        token: this.getJwtToken({
          id: user.id,
          session_version: user.session_version,
        }),
      };
    } catch (error) {
      this.handleDBErrors(error);
    }
  }

  async login(loginUserDto: LoginUserDto) {
    const { password, email } = loginUserDto;

    const user = await this.userRepository.findOne({
      where: { email: email.toLowerCase().trim() },
      select: {
        id: true,
        email: true,
        password: true,
        full_name: true,
        is_active: true,
        roles: true,
        session_version: true,
      },
    });

    if (!user || !(await bcrypt.compare(password, user.password))) {
      throw new UnauthorizedException('Credentials are not valid');
    }

    if (!user.is_active) {
      throw new UnauthorizedException('User is inactive, contact an admin');
    }

    const { password: _, ...userWithoutPassword } = user;

    return {
      ...userWithoutPassword,
      token: this.getJwtToken({
        id: user.id,
        session_version: user.session_version,
      }),
    };
  }

  async changePassword(
    id: string,
    { currentPassword, newPassword }: ChangePasswordDto,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const users = manager.getRepository(User);
      const user = await users.findOne({
        where: { id, is_active: true },
        select: {
          id: true,
          email: true,
          password: true,
          session_version: true,
        },
        lock: { mode: 'pessimistic_write' },
      });

      if (!user || !(await bcrypt.compare(currentPassword, user.password))) {
        throw new UnauthorizedException('Current password is incorrect');
      }

      user.password = await bcrypt.hash(newPassword, 10);
      user.session_version += 1;
      await users.save(user);

      return { message: 'Password changed successfully' };
    });
  }

  async checkAuthStatus(currentUser: User) {
    const user = await this.userRepository.findOne({
      where: { id: currentUser.id, is_active: true },
      select: {
        id: true,
        email: true,
        full_name: true,
        is_active: true,
        roles: true,
        session_version: true,
        created_at: true,
        updated_at: true,
      },
    });

    if (!user || user.session_version !== currentUser.session_version) {
      throw new UnauthorizedException('Token not valid');
    }

    return {
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      is_active: user.is_active,
      roles: user.roles,
      session_version: user.session_version,
      created_at: user.created_at,
      updated_at: user.updated_at,
      token: this.getJwtToken({
        id: user.id,
        session_version: user.session_version,
      }),
    };
  }

  private getJwtToken(payload: JwtPayload) {
    return this.jwtService.sign(payload);
  }

  private handleDBErrors(error: unknown): never {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === '23505'
    ) {
      throw new BadRequestException('A user with that email already exists');
    }

    this.logger.error('User persistence failed');
    throw new InternalServerErrorException('Please check server logs');
  }
}
