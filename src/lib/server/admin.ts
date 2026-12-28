import { eq } from 'drizzle-orm';
import { administration, user } from './auth-schema';
import { db, type DbTransaction } from './db';

export type AdminTransaction = DbTransaction;

export function withAdministrator(
  userId: string,
  action: (tx: AdminTransaction) => Promise<Response>,
  { exclusive = false }: { exclusive?: boolean } = {}
) {
  return db.transaction(
    async (tx) => {
      // Check the live role only after acquiring the lock used by role changes.
      await tx
        .select({ singleton: administration.singleton })
        .from(administration)
        .for(exclusive ? 'update' : 'share');
      const [actor] = await tx.select({ admin: user.admin }).from(user).where(eq(user.id, userId));
      if (!actor?.admin)
        return Response.json({ message: 'Administrator access required.' }, { status: 403 });
      return action(tx);
    },
    { isolationLevel: 'read committed' }
  );
}
