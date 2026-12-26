import { z } from 'zod';

/** Returned by login and registration. */
export const accessTokenSchema = z
  .object({
    id: z.uuid().describe('ID of the logged-in user'),
    accessToken: z
      .string()
      .describe('JWT to send as "Authorization: Bearer <accessToken>"'),
  })
  .meta({ id: 'AccessToken' });
export type AccessToken = z.infer<typeof accessTokenSchema>;

/** Returned by present-code. */
export const resetTokenSchema = z
  .object({
    id: z.uuid().describe('ID of the user the code was issued to'),
    resetToken: z
      .string()
      .describe(
        'Password reset token (expires after 5 minutes); send it to reset-password as "Authorization: Bearer <resetToken>"',
      ),
  })
  .meta({ id: 'ResetToken' });
export type ResetToken = z.infer<typeof resetTokenSchema>;
