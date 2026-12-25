import { db } from '@/services/prisma.service'
import 'server-only'

/** Preserve existing user data and recover a competing first insertion. */
export async function ensureUser(create) {
	try {
		return await db.orm.public.User.upsert({ update: {}, create })
	} catch (error) {
		// 23505: PostgreSQL unique violation
		if (error.sqlState !== '23505') throw error
		const user = await db.orm.public.User.where({ clerkId: create.clerkId }).first()
		if (!user) throw error
		return user
	}
}

/**
 * Same guarantee, and says whether this call inserted the row: `created` is
 * true for one call per account, the one that inserted it.
 *
 * It is a single INSERT ... ON CONFLICT DO NOTHING: of several first requests
 * arriving together PostgreSQL lets exactly one insert, the others wait for
 * it, insert nothing and do not fail. A row inserted first by ensureUser (the
 * webhook of a payment) already exists here: `created` is false.
 */
export async function createUserIfMissing(create) {
	const count = await db.orm.public.User.createAndCount([create], { onConflict: 'skip' })
	return { created: count === 1 }
}
