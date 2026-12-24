import { z } from 'zod';

export const loginSchema = z
  .strictObject({
    /** Username or email; an "@" means email. */
    login: z.string().trim().min(1).max(254),
    // Capped so huge inputs cannot be used to make hashing expensive.
    password: z.string().min(1).max(128),
  })
  .meta({ id: 'LoginRequest' });
export type LoginDto = z.infer<typeof loginSchema>;

const email = z.string().trim().toLowerCase().pipe(z.email());

export const requestCodeSchema = z
  .strictObject({ email })
  .meta({ id: 'RequestCodeRequest' });
export type RequestCodeDto = z.infer<typeof requestCodeSchema>;

export const requestEmailVerificationSchema = z
  .strictObject({ email })
  .meta({ id: 'RequestEmailVerificationRequest' });
export type RequestEmailVerificationDto = z.infer<
  typeof requestEmailVerificationSchema
>;

export const presentCodeSchema = z
  .strictObject({
    email,
    code: z.string().regex(/^\d{6}$/, { error: 'code must be 6 digits' }),
  })
  .meta({ id: 'PresentCodeRequest' });
export type PresentCodeDto = z.infer<typeof presentCodeSchema>;

export const resetPasswordSchema = z
  .strictObject({
    // Same rules as registration (see users.schemas.ts).
    password: z.string().min(8).max(128),
  })
  .meta({ id: 'ResetPasswordRequest' });
export type ResetPasswordDto = z.infer<typeof resetPasswordSchema>;
