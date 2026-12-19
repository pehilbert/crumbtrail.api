import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { MailModule } from '../mail/mail.module.js';
import { RateLimitModule } from '../rate-limit/rate-limit.module.js';
import { SecurityModule } from '../security/security.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { UsersModule } from '../users/users.module.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import {
  PasswordResetCode,
  PasswordResetCodeSchema,
} from './password-reset-code.schema.js';
import { PasswordResetService } from './password-reset.service.js';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PasswordResetCode.name, schema: PasswordResetCodeSchema },
    ]),
    UsersModule,
    SecurityModule,
    SessionsModule,
    MailModule,
    RateLimitModule,
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordResetService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AuthModule {}
