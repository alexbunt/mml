import { eq } from 'drizzle-orm';
import { administration, user } from './auth-schema';
import { db } from './db';

export type AdminTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export function withAdministrator(
  userId: string,
  action: (tx: AdminTransaction) => Promise<Response>
) {
  return db.transaction(
    async (tx) => {
      // Check the live role only after acquiring the lock used by role changes.
      await tx.select({ singleton: administration.singleton }).from(administration).for('update');
      const [actor] = await tx.select({ admin: user.admin }).from(user).where(eq(user.id, userId));
      if (!actor?.admin)
        return Response.json({ message: 'Administrator access required.' }, { status: 403 });
      return action(tx);
    },
    { isolationLevel: 'read committed' }
  );
}
