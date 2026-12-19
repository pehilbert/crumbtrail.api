import { Module } from '@nestjs/common';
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
  providers: [RateLimitService, RateLimitGuard],
  exports: [RateLimitService, RateLimitGuard],
})
export class RateLimitModule {}
