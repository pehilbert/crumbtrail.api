import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';

export const RESET_CODE_ATTEMPTS = 3;
export const RESET_CODE_MINUTES = 15;

/**
 * A user's current password reset code and the reset token minted from it.
 * See docs/model/password_reset_code.txt.
 */
@Schema({
  collection: 'passwordResetCodes',
  timestamps: { createdAt: 'createdAt', updatedAt: false },
  versionKey: false,
})
export class PasswordResetCode {
  @Prop({ type: String, default: () => randomUUID() })
  _id: string;

  /** Unique: each user has at most one code. */
  @Prop({ type: String, required: true, unique: true })
  userId: string;

  /** Hex HMAC-SHA256 of the code. The code itself is never stored. */
  @Prop({ type: String, required: true })
  codeHash: string;

  @Prop({ type: Boolean, default: true })
  codeValid: boolean;

  @Prop({ type: Date, required: true })
  expiresAt: Date;

  @Prop({ type: Number, default: RESET_CODE_ATTEMPTS })
  attemptsRemaining: number;

  @Prop({ type: Boolean, default: false })
  tokenValid: boolean;

  /**
   * Mongo's TTL monitor cleans the record up half an hour after creation. That
   * is later than the code (15 min) plus the token minted from it (5 min).
   */
  @Prop({ type: Date, expires: 30 * 60 })
  createdAt: Date;
}

export const PasswordResetCodeSchema =
  SchemaFactory.createForClass(PasswordResetCode);
