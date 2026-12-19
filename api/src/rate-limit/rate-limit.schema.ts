import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * One fixed-window counter. The ID is a hash of the limit's name and the
 * client, so no IP address is stored.
 */
@Schema({ collection: 'rateLimits', versionKey: false })
export class RateLimitCounter {
  @Prop({ type: String })
  _id: string;

  @Prop({ type: Number, required: true })
  count: number;

  // When the window ends. Mongo's TTL monitor deletes the record shortly after;
  // the limiter itself treats a passed `resetAt` as an empty window.
  @Prop({ type: Date, required: true, expires: 0 })
  resetAt: Date;
}

export const RateLimitCounterSchema =
  SchemaFactory.createForClass(RateLimitCounter);
