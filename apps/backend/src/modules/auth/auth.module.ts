import { RecoveryRateLimitGuard } from './recovery-rate-limit.guard';
import { AccountRecoveryService } from './account-recovery.service';
import { AccountRecoveryController } from './account-recovery.controller';
import { Module, forwardRef } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { JwtModule } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

import { PrismaModule } from '../../prisma/prisma.module';

import { AuthTokenService } from './auth-token.service';
import { AuthController } from './auth.controller';
import { UserModule } from '../user/user.module';
import { AuthCommands } from './commands';
import { AuthQueries } from './queries';
import { ProviderDashboardModule } from '../provider/dashboard/provider-dashboard.module';
import { RefreshTokenService } from './refresh-token.service';
import { ConfigModule } from '../../config/config.module';

import { EmailModule } from '../notification/email.module';
@Module({
  controllers: [AuthController, AccountRecoveryController],
  providers: [
    AccountRecoveryService,
    RecoveryRateLimitGuard,
    AuthTokenService,
    RefreshTokenService,
    ...AuthCommands,
    ...AuthQueries,
  ],
  imports: [
    ProviderDashboardModule,
    ConfigModule,
    EmailModule,
    forwardRef(() => UserModule),
    PrismaModule,
    CqrsModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.getOrThrow<string>('auth.jwtSecret'),
      }),
    }),
  ],
  exports: [AuthTokenService],
})
export class AuthModule {}
