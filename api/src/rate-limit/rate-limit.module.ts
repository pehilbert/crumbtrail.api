import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { RateLimitGuard } from './rate-limit.guard.js';
import {
  RateLimitCounter,
  RateLimitCounterSchema,
} from './rate-limit.schema.js';
import { RateLimitService } from './rate-limit.service.js';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: RateLimitCounter.name, schema: RateLimitCounterSchema },
    ]),
  ],
  providers: [RateLimitService, { provide: APP_GUARD, useClass: RateLimitGuard }],
  exports: [RateLimitService],
})
export class RateLimitModule {}
