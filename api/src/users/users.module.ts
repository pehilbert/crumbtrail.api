import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MailModule } from '../mail/mail.module.js';
import { RecipeAuthorsModule } from '../recipes/recipe-authors.module.js';
import { RateLimitModule } from '../rate-limit/rate-limit.module.js';
import { SecurityModule } from '../security/security.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { EmailVerificationService } from './email-verification.service.js';
import { User, UserSchema } from './user.schema.js';
import { UserSearchService } from './user-search.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
    SecurityModule,
    SessionsModule,
    MailModule,
    RateLimitModule,
    RecipeAuthorsModule,
  ],
  controllers: [UsersController],
  providers: [UsersService, UserSearchService, EmailVerificationService],
  exports: [UsersService, EmailVerificationService],
})
export class UsersModule {}
