import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { auth } from '@clerk/nextjs/server'
import { Client } from 'pg'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUser } from '@/app/actions/app/createUser'
import { createToken, deleteToken, getAllToken } from '@/app/actions/tokens/TokensCRUD'
import { GET } from '@/app/api/tokens/route'
import { hashApiKey, previewApiKey } from '@/helpers/apiKey'
import { chargeOneCredit, findActiveApiToken, getUsageByToken, NoCreditsLeftError } from '@/services/database.service'
import { generateJwt } from '@/services/jwt.service'
import { prisma } from '@/services/prisma.service'
import { processWebhook, saveWebhooks } from '@/services/webhook.service'

if (process.env.FORVOYEZ_INTEGRATION_DATABASE !== 'disposable') {
	throw new Error('Run pnpm test:integration: these tests require their own disposable database')
}

vi.mock('@clerk/nextjs/server')
vi.mock('@/services/serverAnalytics.service')

beforeEach(async () => {
	await prisma.webhookEvent.deleteMany()
	await prisma.subscription.deleteMany()
	await prisma.plan.deleteMany()
	await prisma.usage.deleteMany()
	await prisma.token.deleteMany()
	await prisma.user.deleteMany()
	auth.mockResolvedValue({ userId: 'owner' })
})
afterAll(() => prisma.$disconnect())

describe('real PostgreSQL concurrency and authorization', () => {
	it('installs all dashboard query indexes in PostgreSQL', async () => {
		const indexes = await prisma.$queryRaw`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`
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
		expect(await prisma.user.count()).toBe(1)
		expect(await createUser()).toEqual({ created: false })
	})

	it('keeps a user created by a webhook as it is, and does not report it as a sign-up', async () => {
		await saveWebhooks({
			meta: { event_name: 'order_created', custom_data: { user_id: 'owner' } },
			data: { id: 'order-1', type: 'orders', attributes: { customer_id: 42 } },
		})
		await prisma.user.update({ where: { clerkId: 'owner' }, data: { credits: 50 } })
		const before = await prisma.user.findUnique({ where: { clerkId: 'owner' } })

		expect(await createUser()).toEqual({ created: false })
		expect(await prisma.user.findUnique({ where: { clerkId: 'owner' } })).toEqual(before)
		expect(before).toMatchObject({ customerId: 42, credits: 50 })
	})

	it('keeps a user created by the dashboard as it is when a webhook arrives', async () => {
		expect(await createUser()).toEqual({ created: true })
		await prisma.user.update({ where: { clerkId: 'owner' }, data: { credits: 7 } })
		const before = await prisma.user.findUnique({ where: { clerkId: 'owner' } })

		await saveWebhooks({
			meta: { event_name: 'order_created', custom_data: { user_id: 'owner' } },
			data: { id: 'order-1', type: 'orders', attributes: { customer_id: 42 } },
		})
		expect(await prisma.user.findUnique({ where: { clerkId: 'owner' } })).toEqual(before)
		expect(await prisma.user.count()).toBe(1)
	})

	it('spends a single credit once across concurrent requests', async () => {
		await prisma.user.create({ data: { clerkId: 'owner', credits: 1 } })
		const work = vi.fn().mockResolvedValue('generated')
		const results = await Promise.allSettled(
			Array.from({ length: 8 }, () => chargeOneCredit('owner', { reason: 'integration test' }, work))
		)
		expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
		const rejected = results.filter(result => result.status === 'rejected')
		expect(rejected.every(result => result.reason instanceof NoCreditsLeftError)).toBe(true)
		expect(work).toHaveBeenCalledTimes(1)
		expect((await prisma.user.findUnique({ where: { clerkId: 'owner' } })).credits).toBe(0)
		expect(await prisma.usage.count()).toBe(1)
	})

	it('refunds failed work and writes no usage entry', async () => {
		await prisma.user.create({ data: { clerkId: 'owner', credits: 1 } })
		await expect(
			chargeOneCredit('owner', { reason: 'integration test' }, () => Promise.reject(new Error('provider unavailable')))
		).rejects.toThrow('provider unavailable')
		expect((await prisma.user.findUnique({ where: { clerkId: 'owner' } })).credits).toBe(1)
		expect(await prisma.usage.count()).toBe(0)
	})

	it('revokes a deleted token and prevents another user from deleting it', async () => {
		await prisma.user.create({ data: { clerkId: 'owner' } })
		const token = await prisma.token.create({
			data: {
				userId: 'owner',
				jwtHash: hashApiKey('real-db-token'),
				name: 'test',
				expiredAt: new Date(Date.now() + 60000),
			},
		})
		expect(await findActiveApiToken('real-db-token', 'other')).toBeNull()
		auth.mockResolvedValue({ userId: 'other' })
		await expect(deleteToken(token.id)).rejects.toThrow('permission')
		expect(await findActiveApiToken('real-db-token', 'owner')).toMatchObject({ id: token.id })
		auth.mockResolvedValue({ userId: 'owner' })
		await deleteToken(token.id)
		expect(await findActiveApiToken('real-db-token', 'owner')).toBeNull()
	})

	it('aggregates reserved JavaScript property names as ordinary token names', async () => {
		await prisma.user.create({ data: { clerkId: 'owner' } })
		await Promise.all(
			['__proto__', 'constructor', 'toString'].map(async name => {
				const token = await prisma.token.create({
					data: { userId: 'owner', jwtHash: hashApiKey(name), name, expiredAt: new Date(Date.now() + 60000) },
				})
				await prisma.usage.create({ data: { userId: 'owner', tokenId: token.id, used: -1 } })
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
		await prisma.plan.create({
			data: { name: 'Refill', productId: 'product', variantId: 'pack', price: 100, packageSize: 50 },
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
		expect((await prisma.user.findUnique({ where: { clerkId: 'owner' } })).credits).toBe(50)
		expect(await prisma.usage.count()).toBe(1)
		expect(await prisma.webhookEvent.count({ where: { processed: true } })).toBe(6)
	})
})

describe('API keys kept only as a hash', () => {
	const expiredAt = new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000)

	// A key as the previous version of the app stores it: its full value next to
	// its hash. SQL, because the Prisma client no longer knows the column.
	async function createOldKey(name = 'old key', stored = {}) {
		const jwt = await generateJwt({ createdAt: new Date(), expiredAt, name, userId: 'owner' })
		const { jwtHash, jwtPreview } = { jwtHash: hashApiKey(jwt), jwtPreview: previewApiKey(jwt), ...stored }
		const id = randomUUID()
		await prisma.$executeRaw`
			INSERT INTO "Token" ("id", "userId", "jwt", "jwtHash", "jwtPreview", "expiredAt", "name")
			VALUES (${id}, 'owner', ${jwt}, ${jwtHash}, ${jwtPreview}, ${expiredAt}, ${name})`
		return { id, jwt }
	}

	// Whole rows, with the column the Prisma client ignores.
	const readRows = () => prisma.$queryRaw`SELECT * FROM "Token" ORDER BY "id"`

	// The migration file itself, on a table that already holds keys.
	async function runMigration() {
		const client = new Client({ connectionString: process.env.DATABASE_URL })
		await client.connect()
		try {
			await client.query(readFileSync('prisma/migrations/20261226100000_erase_plaintext_keys/migration.sql', 'utf8'))
		} finally {
			await client.end()
		}
	}

	const callApi = jwt =>
		GET(new Request('https://forvoyez.com/api/tokens', { headers: { Authorization: `Bearer ${jwt}` } }))

	beforeEach(async () => {
		vi.stubEnv('JWT_SECRET', 'test-only-secret-with-at-least-32-bytes')
		await prisma.user.create({ data: { clerkId: 'owner', credits: 3 } })
	})
	afterEach(() => vi.unstubAllEnvs())

	it.each([
		['with its hash', {}],
		['without its hash', { jwtHash: null, jwtPreview: null }],
	])('erases an old key stored %s, still accepts it, and refuses it once deleted', async (_, stored) => {
		const { id, jwt } = await createOldKey('old key', stored)
		await runMigration()

		const [row] = await readRows()
		expect(row).toMatchObject({ jwt: null, jwtHash: hashApiKey(jwt), jwtPreview: previewApiKey(jwt) })
		const response = await callApi(jwt)
		expect(response.status).toBe(200)
		expect(await response.json()).toMatchObject({ token: { name: 'old key' }, user: { credits: 3, id: 'owner' } })
		expect(await getAllToken()).toMatchObject([{ id, jwt: previewApiKey(jwt) }])

		expect(await deleteToken(id)).toEqual({ id })
		expect((await callApi(jwt)).status).toBe(401)
	})

	it('accepts a key the previous version writes after the migration, and erases it when run again', async () => {
		await createOldKey('before')
		await runMigration()
		const [before] = await readRows()

		const { id, jwt } = await createOldKey('during the switch')
		expect((await callApi(jwt)).status).toBe(200)
		await runMigration()
		const rows = await readRows()
		expect(rows).toContainEqual(before)
		expect(rows.find(row => row.id === id)).toMatchObject({ jwt: null, jwtHash: hashApiKey(jwt) })
		expect((await callApi(jwt)).status).toBe(200)

		await runMigration()
		expect(await readRows()).toEqual(rows)
	})

	it('does not erase a key whose hash is not its own', async () => {
		const { jwt } = await createOldKey('wrong hash', { jwtHash: hashApiKey('another key') })
		await runMigration()
		expect(await readRows()).toMatchObject([{ jwt, jwtHash: hashApiKey('another key') }])
	})

	it('never stores a new key in full, and shows it only once', async () => {
		const created = await createToken({ createdAt: new Date(), expiredAt, name: 'new key' })
		expect(created).toEqual({
			id: expect.any(String),
			jwt: expect.any(String),
			jwt_shortened: previewApiKey(created.jwt),
		})
		const rows = await readRows()
		expect(rows).toMatchObject([{ jwt: null, jwtHash: hashApiKey(created.jwt) }])
		expect(JSON.stringify(rows)).not.toContain(created.jwt)
		expect((await callApi(created.jwt)).status).toBe(200)

		const listed = JSON.stringify(await getAllToken())
		expect(listed).toContain(previewApiKey(created.jwt))
		expect(listed).not.toContain(created.jwt)
		expect(listed).not.toContain(hashApiKey(created.jwt))

		expect(await deleteToken(created.id)).toEqual({ id: created.id })
		expect((await callApi(created.jwt)).status).toBe(401)
	})

	it('does not accept the hash of a key as a key', async () => {
		const { jwt } = await createOldKey()
		await runMigration()
		expect((await callApi(hashApiKey(jwt))).status).toBe(401)
		expect(await findActiveApiToken(hashApiKey(jwt), 'owner')).toBeNull()
	})
})
