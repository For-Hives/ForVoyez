import { readFileSync } from 'node:fs'
import { auth } from '@clerk/nextjs/server'
import { all } from '@prisma/orm-postgres/orm-client'
import { Client } from 'pg'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUser } from '@/app/actions/app/createUser'
import { createToken, deleteToken, getAllToken } from '@/app/actions/tokens/TokensCRUD'
import { GET } from '@/app/api/tokens/route'
import { hashApiKey, previewApiKey } from '@/helpers/apiKey'
import { chargeOneCredit, findActiveApiToken, getUsageByToken, NoCreditsLeftError } from '@/services/database.service'
import { generateJwt } from '@/services/jwt.service'
import { closeDatabase, db } from '@/services/prisma.service'
import { processWebhook, saveWebhooks } from '@/services/webhook.service'

if (process.env.FORVOYEZ_INTEGRATION_DATABASE !== 'disposable') {
	throw new Error('Run pnpm test:integration: these tests require their own disposable database')
}

vi.mock('@clerk/nextjs/server')
vi.mock('@/services/serverAnalytics.service')

beforeEach(async () => {
	await db.orm.public.WebhookEvent.where(all()).deleteAll()
	await db.orm.public.Subscription.where(all()).deleteAll()
	await db.orm.public.Plan.where(all()).deleteAll()
	await db.orm.public.Usage.where(all()).deleteAll()
	await db.orm.public.Token.where(all()).deleteAll()
	await db.orm.public.User.where(all()).deleteAll()
	auth.mockResolvedValue({ userId: 'owner' })
})
afterAll(() => closeDatabase())

async function count(model, where = {}) {
	const { total } = await db.orm.public[model].where(where).aggregate(row => ({ total: row.count() }))
	return total
}

describe('real PostgreSQL concurrency and authorization', () => {
	it('installs all dashboard query indexes in PostgreSQL', async () => {
		const indexes = await db.query(
			db.raw.sql`SELECT indexname::text FROM pg_indexes WHERE schemaname = 'public'`
				.returnsRow({ indexname: 'pg/text@1' })
				.build()
		)
		expect(indexes.map(index => index.indexname)).toEqual(
			expect.arrayContaining([
				'Token_userId_expiredAt_idx',
				'Usage_userId_usedAt_idx',
				'Usage_userId_used_idx',
				'Subscription_userId_status_renewsAt_idx',
			])
		)
	})

	it('creates one user under concurrent first visits without unique-key failures', async () => {
		const answers = await Promise.all(Array.from({ length: 12 }, () => createUser()))
		// one account, one sign-up: only the request that inserted the row says so
		expect(answers.filter(answer => answer.created)).toEqual([{ created: true }])
		expect(answers.filter(answer => !answer.created)).toEqual(Array(11).fill({ created: false }))
		expect(await count('User')).toBe(1)
		expect(await createUser()).toEqual({ created: false })
	})

	it('keeps a user created by a webhook as it is, and does not report it as a sign-up', async () => {
		await saveWebhooks({
			meta: { event_name: 'order_created', custom_data: { user_id: 'owner' } },
			data: { id: 'order-1', type: 'orders', attributes: { customer_id: 42 } },
		})
		await db.orm.public.User.where({ clerkId: 'owner' }).updateFirst({ credits: 50 })
		const before = await db.orm.public.User.where({ clerkId: 'owner' }).first()

		expect(await createUser()).toEqual({ created: false })
		expect(await db.orm.public.User.where({ clerkId: 'owner' }).first()).toEqual(before)
		expect(before).toMatchObject({ customerId: 42, credits: 50 })
	})

	it('keeps a user created by the dashboard as it is when a webhook arrives', async () => {
		expect(await createUser()).toEqual({ created: true })
		await db.orm.public.User.where({ clerkId: 'owner' }).updateFirst({ credits: 7 })
		const before = await db.orm.public.User.where({ clerkId: 'owner' }).first()

		await saveWebhooks({
			meta: { event_name: 'order_created', custom_data: { user_id: 'owner' } },
			data: { id: 'order-1', type: 'orders', attributes: { customer_id: 42 } },
		})
		expect(await db.orm.public.User.where({ clerkId: 'owner' }).first()).toEqual(before)
		expect(await count('User')).toBe(1)
	})

	it('spends a single credit once across concurrent requests', async () => {
		await db.orm.public.User.create({ clerkId: 'owner', credits: 1 })
		const work = vi.fn().mockResolvedValue('generated')
		const results = await Promise.allSettled(
			Array.from({ length: 8 }, () => chargeOneCredit('owner', { reason: 'integration test' }, work))
		)
		expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
		const rejected = results.filter(result => result.status === 'rejected')
		expect(rejected.every(result => result.reason instanceof NoCreditsLeftError)).toBe(true)
		expect(work).toHaveBeenCalledTimes(1)
		expect((await db.orm.public.User.where({ clerkId: 'owner' }).first()).credits).toBe(0)
		expect(await count('Usage')).toBe(1)
	})

	it('refunds failed work and writes no usage entry', async () => {
		await db.orm.public.User.create({ clerkId: 'owner', credits: 1 })
		await expect(
			chargeOneCredit('owner', { reason: 'integration test' }, () => Promise.reject(new Error('provider unavailable')))
		).rejects.toThrow('provider unavailable')
		expect((await db.orm.public.User.where({ clerkId: 'owner' }).first()).credits).toBe(1)
		expect(await count('Usage')).toBe(0)
	})

	it('revokes a deleted token and prevents another user from deleting it', async () => {
		await db.orm.public.User.create({ clerkId: 'owner' })
		const token = await db.orm.public.Token.create({
			userId: 'owner',
			jwt: 'real-db-token',
			name: 'test',
			expiredAt: new Date(Date.now() + 60000),
		})
		expect(await findActiveApiToken(token.jwt, 'other')).toBeNull()
		auth.mockResolvedValue({ userId: 'other' })
		await expect(deleteToken(token.id)).rejects.toThrow('permission')
		expect(await findActiveApiToken(token.jwt, 'owner')).toMatchObject({ id: token.id })
		auth.mockResolvedValue({ userId: 'owner' })
		await deleteToken(token.id)
		expect(await findActiveApiToken(token.jwt, 'owner')).toBeNull()
	})

	it('aggregates reserved JavaScript property names as ordinary token names', async () => {
		await db.orm.public.User.create({ clerkId: 'owner' })
		await Promise.all(
			['__proto__', 'constructor', 'toString'].map(async name => {
				const token = await db.orm.public.Token.create({
					userId: 'owner',
					jwt: name,
					name,
					expiredAt: new Date(Date.now() + 60000),
				})
				await db.orm.public.Usage.create({ userId: 'owner', tokenId: token.id, used: -1 })
			})
		)
		expect(await getUsageByToken()).toEqual(
			expect.arrayContaining([
				{ token: '__proto__', used: 1 },
				{ token: 'constructor', used: 1 },
				{ token: 'toString', used: 1 },
			])
		)
	})
	it('stores concurrent first webhook deliveries and credits their order only once', async () => {
		await db.orm.public.Plan.create({
			name: 'Refill',
			productId: 'product',
			variantId: 'pack',
			price: 100,
			packageSize: 50,
		})
		const payload = {
			meta: { event_name: 'order_created', custom_data: { user_id: 'owner' } },
			data: {
				id: 'order-1',
				type: 'orders',
				attributes: { customer_id: 42, status: 'paid', first_order_item: { variant_id: 'pack' } },
			},
		}
		const ids = await Promise.all(Array.from({ length: 6 }, () => saveWebhooks(payload)))
		expect(await Promise.all(ids.map(id => processWebhook(id)))).toEqual(Array(6).fill(true))
		expect((await db.orm.public.User.where({ clerkId: 'owner' }).first()).credits).toBe(50)
		expect(await count('Usage')).toBe(1)
		expect(await count('WebhookEvent', { processed: true })).toBe(6)
	})
})

describe('API keys found by their hash', () => {
	const expiredAt = new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000)

	// A key as the previous version of the app stored it: the full value, nothing else.
	async function createOldKey(name = 'old key') {
		const jwt = await generateJwt({ createdAt: new Date(), expiredAt, name, userId: 'owner' })
		await db.orm.public.Token.create({ expiredAt, jwt, name, userId: 'owner' })
		return jwt
	}

	// The migration file itself, on a table that already holds keys.
	async function runMigration() {
		const client = new Client({ connectionString: process.env.DATABASE_URL })
		await client.connect()
		try {
			await client.query(readFileSync('prisma/migrations/20261224100000_token_hash/migration.sql', 'utf8'))
		} finally {
			await client.end()
		}
	}

	const callApi = jwt =>
		GET(new Request('https://forvoyez.com/api/tokens', { headers: { Authorization: `Bearer ${jwt}` } }))

	beforeEach(async () => {
		vi.stubEnv('JWT_SECRET', 'test-only-secret-with-at-least-32-bytes')
		await db.orm.public.User.create({ clerkId: 'owner', credits: 3 })
	})
	afterEach(() => vi.unstubAllEnvs())

	it('keeps an old key working before the migration, after it, and once its value is erased', async () => {
		const jwt = await createOldKey()
		expect((await callApi(jwt)).status).toBe(200)

		await runMigration()
		const [row] = await db.orm.public.Token.all()
		// the SQL and the app agree, and the key is still there
		expect(row).toMatchObject({ jwt, jwtHash: hashApiKey(jwt), jwtPreview: previewApiKey(jwt) })
		expect((await callApi(jwt)).status).toBe(200)

		await db.orm.public.Token.where(all()).updateAndCount({ jwt: null })
		const response = await callApi(jwt)
		expect(response.status).toBe(200)
		expect(await response.json()).toMatchObject({ token: { name: 'old key' }, user: { credits: 3, id: 'owner' } })
	})

	it('can run the migration again without changing anything', async () => {
		await createOldKey('first')
		await runMigration()
		await createToken({ createdAt: new Date(), expiredAt, name: 'second' })
		const before = await db.orm.public.Token.orderBy(token => token.id.asc()).all()
		await runMigration()
		expect(await db.orm.public.Token.orderBy(token => token.id.asc()).all()).toEqual(before)
	})

	it('stores a new key with its hash and never sends the hash or the key back to the dashboard', async () => {
		const created = await createToken({ createdAt: new Date(), expiredAt, name: 'new key' })
		expect(created).toEqual({
			id: expect.any(String),
			jwt: expect.any(String),
			jwt_shortened: previewApiKey(created.jwt),
		})
		// the previous version of the app can still find it
		expect(await db.orm.public.Token.where({ jwt: created.jwt }).first()).toMatchObject({ id: created.id })
		expect((await callApi(created.jwt)).status).toBe(200)

		const listed = JSON.stringify(await getAllToken())
		expect(listed).toContain(previewApiKey(created.jwt))
		expect(listed).not.toContain(created.jwt)
		expect(listed).not.toContain(hashApiKey(created.jwt))

		expect(await deleteToken(created.id)).toEqual({ id: created.id })
		expect((await callApi(created.jwt)).status).toBe(401)
	})

	it('does not accept the hash of a key as a key', async () => {
		const jwt = await createOldKey()
		await runMigration()
		expect((await callApi(hashApiKey(jwt))).status).toBe(401)
		expect(await findActiveApiToken(hashApiKey(jwt), 'owner')).toBeNull()
	})
})
