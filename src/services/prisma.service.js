import postgres from '@prisma/orm-postgres/runtime'
import { contractFromJson } from '@prisma/orm-postgres/static'
import pg from 'pg'
import { pgPoolConfig } from '@/helpers/databaseUrl'
import contractJson from '@/prisma/contract.json' with { type: 'json' }

// Prisma 8 runs its queries on a node-postgres pool, which reads DATABASE_URL
// differently: pgPoolConfig keeps the Prisma 6 meaning of its parameters
// (timeouts, pool size, `sslmode`). Nothing connects before the first query.
const pool = new pg.Pool(pgPoolConfig(process.env.DATABASE_URL))

// Without a listener, node-postgres ends the process when the server closes an
// idle connection. The pool drops it and opens another one by itself.
pool.on('error', error => console.error('idle database connection lost:', error.code ?? error.name))

const db = postgres({
	contract: contractFromJson(contractJson),
	pg: pool,
	// The Prisma 7 CLI applies the migrations, so the database has no Prisma 8
	// contract signature to compare with (see prisma.config.ts).
	verifyContractSignature: false,
})

/** Closes the client and its pool: for scripts and tests, never in a request. */
async function closeDatabase() {
	await db.close()
	await pool.end()
}

export { closeDatabase, db }
