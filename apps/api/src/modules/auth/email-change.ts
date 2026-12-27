import { and, eq, isNull } from 'drizzle-orm';
import type { Executor } from '../../db/client.js';
import { userTokens, users } from '../../db/schema/index.js';

/**
 * Cancel a pending email change and void its link. Called when the owner
 * cancels it, and whenever the password is reset or changed, so the natural
 * response to a suspected takeover also stops a change already requested
 * (AUD-389). Locking a user does the same in the database (migration 0031).
 */
export async function cancelPendingEmailChange(tx: Executor, userId: string): Promise<void> {
  await tx
    .update(users)
    .set({ pendingEmail: null, pendingEmailExpiresAt: null, updatedAt: new Date() })
    .where(eq(users.id, userId));
  await tx
    .delete(userTokens)
    .where(
      and(
        eq(userTokens.userId, userId),
        eq(userTokens.purpose, 'email_change'),
        isNull(userTokens.usedAt),
      ),
    );
}
