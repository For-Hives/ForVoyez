// Every kind of query the app sends, on a real PostgreSQL whose tables come
// from prisma/migrations: the unit tests only see a stand-in of the client.

import { auth } from '@clerk/nextjs/server'
import { all } from '@prisma/orm-postgres/orm-client'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createToken, deleteToken, getAllToken } from '@/app/actions/tokens/TokensCRUD'
import { GET } from '@/app/api/tokens/route'
import {
	getCreditsFromUserId,
	getCustomerIdFromUser,
	getPlans,
	getSubscriptionFromUserId,
	getUsageForUser,
	syncPlans,
} from '@/services/database.service'
import { getVariant, listPrice, listProducts } from '@/services/lemonsqueezy.service'
import { closeDatabase, db } from '@/services/prisma.service'
import { getPlanLabel, processWebhook, saveWebhooks } from '@/services/webhook.service'

if (process.env.FORVOYEZ_INTEGRATION_DATABASE !== 'disposable') {
	throw new Error('Run pnpm test:integration: these tests require their own disposable database')
}

vi.mock('@clerk/nextjs/server')
vi.mock('@/services/lemonsqueezy.service')

const { Plan, Subscription, Token, Usage, User, WebhookEvent } = db.orm.public
const HOUR = 60 * 60 * 1000

function subscriptionEvent(name, attributes = {}) {
	return {
		meta: { event_name: name, custom_data: { user_id: 'owner' } },
		data: {
			id: 'sub-1',
			type: 'subscriptions',
			attributes: {
				first_subscription_item: { subscription_id: 'sub-1' },
				updated_at: '2026-12-01T10:00:00.000000Z',
				status_formatted: 'Active',
				user_email: 'jane.doe@example.com',
				user_name: 'Jane Doe',
				trial_ends_at: null,
				renews_at: '2027-01-01T10:00:00.000000Z',
				variant_id: 'starter',
				customer_id: 42,
				ends_at: null,
				status: 'active',
				order_id: 7,
				...attributes,
			},
		},
	}
}

function invoice(id, billingReason) {
	return {
		meta: { event_name: 'subscription_payment_success', custom_data: { user_id: 'owner' } },
		data: {
			attributes: {
				created_at: '2026-12-01T10:00:05.000000Z',
				billing_reason: billingReason,
				subscription_id: 'sub-1',
			},
			type: 'subscription-invoices',
			id,
		},
	}
}

async function deliver(payload) {
	const id = await saveWebhooks(payload)
	const processed = await processWebhook(id)
	return { event: await WebhookEvent.where({ id }).first(), processed }
}

const credits = async () => (await User.where({ clerkId: 'owner' }).first()).credits
const subscription = () => Subscription.where({ lemonSqueezyId: 'sub-1' }).include('plan').first()

beforeEach(async () => {
	vi.stubEnv('JWT_SECRET', 'integration-tests-only-secret-of-32-characters')
	await WebhookEvent.where(all()).deleteAll()
	await Subscription.where(all()).deleteAll()
	await Plan.where(all()).deleteAll()
	await Usage.where(all()).deleteAll()
	await Token.where(all()).deleteAll()
	await User.where(all()).deleteAll()
	auth.mockResolvedValue({ userId: 'owner' })
	await User.create({ clerkId: 'owner' })
	await Plan.createAll([
		{ billingCycle: 'month', packageSize: 100, productId: 'p', variantId: 'starter', price: 900, name: 'Starter' },
		{ billingCycle: 'month', packageSize: 250, productId: 'p', variantId: 'growth', price: 1900, name: 'Growth' },
	])
})
afterAll(() => closeDatabase())

describe('subscription webhooks', () => {
	it('credits a renewal, an upgrade and its invoice, each of them once', async () => {
		expect((await deliver(subscriptionEvent('subscription_created'))).processed).toBe(true)
		expect(await subscription()).toMatchObject({ customerId: '42', oldPlanId: null, plan: { variantId: 'starter' } })
		expect((await User.where({ clerkId: 'owner' }).first()).customerId).toBe(42)

		await deliver(invoice('invoice-1', 'renewal'))
		await deliver(invoice('invoice-1', 'renewal'))
		expect(await credits()).toBe(100)

		// the invoice of the upgrade arrives before the plan change: refused, then credited once resent
		const early = await deliver(invoice('invoice-2', 'updated'))
		expect(early.processed).toBe(false)
		expect(early.event.processingError).toContain('plan change not processed yet')
		expect(await credits()).toBe(100)

		const change = await deliver(subscriptionEvent('subscription_updated', { variant_id: 'growth' }))
		expect(change.event.processingError).toMatch(/^Plan change applied: plan \d+ -> plan \d+$/)
		expect((await subscription()).plan.variantId).toBe('growth')

		await deliver(invoice('invoice-2', 'updated'))
		expect(await credits()).toBe(250)
		expect((await subscription()).oldPlanId).toBeNull()

		// an older state delivered late does not move the plan back
		await deliver(subscriptionEvent('subscription_updated', { updated_at: '2026-11-01T10:00:00.000000Z' }))
		expect((await subscription()).plan.variantId).toBe('growth')
		expect(
			(
				await Usage.where({ userId: 'owner' })
					.orderBy(usage => usage.usedAt.asc())
					.all()
			).map(row => row.used)
		).toEqual([100, 150])
	})

	it('cancels and resumes a subscription', async () => {
		await deliver(subscriptionEvent('subscription_created'))
		await deliver(subscriptionEvent('subscription_cancelled', { ends_at: '2027-01-01T10:00:00.000000Z' }))
		expect(await subscription()).toMatchObject({ endsAt: '2027-01-01T10:00:00.000000Z', status: 'cancelled' })
		await deliver(subscriptionEvent('subscription_resumed'))
		expect(await subscription()).toMatchObject({ status: 'active', endsAt: null })
	})

	it.each(['subscription_cancelled', 'subscription_resumed'])(
		'does not mark %s processed when the subscription does not exist',
		async name => {
			const { event, processed } = await deliver(subscriptionEvent(name))
			expect(processed).toBe(false)
			expect(event).toMatchObject({ processingError: 'No Subscription found to change', processed: false })
		}
	)

	it('leaves nothing behind when an event fails halfway', async () => {
		const { event, processed } = await deliver({
			meta: { event_name: 'order_created', custom_data: { user_id: 'owner' } },
			data: {
				attributes: { first_order_item: { variant_id: 'unknown' }, customer_id: 42, status: 'paid' },
				type: 'orders',
				id: 'order-1',
			},
		})
		expect(processed).toBe(false)
		expect(event.processingError).toContain('Plan not found for variant unknown')
		// saveWebhooks does not touch an existing account, the failed transaction did and was undone
		expect(await User.where({ clerkId: 'owner' }).first()).toMatchObject({ customerId: null, credits: 0 })
	})

	it('names the plan of a variant', async () => {
		expect(await getPlanLabel('growth')).toEqual({ billingCycle: 'month', name: 'Growth' })
		expect(await getPlanLabel('none')).toBeNull()
	})
})

describe('API keys', () => {
	it('stores a key created from the ISO dates of the browser, lists it and answers the account', async () => {
		const createdAt = new Date().toISOString()
		const expiredAt = new Date(Date.now() + HOUR).toISOString()
		const token = await createToken({ name: 'Site', createdAt, expiredAt })
		expect(await Token.where({ id: token.id }).first()).toMatchObject({
			createdAt: new Date(createdAt),
			expiredAt: new Date(expiredAt),
		})

		const [listed] = await getAllToken()
		expect(listed).toMatchObject({ jwt: token.jwt_shortened, name: 'Site', id: token.id })

		const account = async () =>
			(
				await GET(new Request('http://localhost/api/tokens', { headers: { Authorization: `Bearer ${token.jwt}` } }))
			).json()
		expect(await account()).toMatchObject({ user: { id: 'owner', credits: 0 }, success: true })

		const common = { statusFormatted: 'Active', customerId: '42', userId: 'owner', orderId: 1, name: 'n', email: 'e' }
		const [starter, growth] = await Plan.orderBy(plan => plan.id.asc()).all()
		await Subscription.createAll([
			{ ...common, lemonSqueezyId: 'old', planId: starter.id, status: 'active', renewsAt: '2027-01-01' },
			{ ...common, lemonSqueezyId: 'new', planId: growth.id, status: 'active', renewsAt: '2027-02-01' },
			{ ...common, lemonSqueezyId: 'end', planId: starter.id, status: 'expired', renewsAt: '2027-03-01' },
		])
		expect(JSON.stringify(await account())).toContain('Growth')

		await deleteToken(token.id)
		expect(await getAllToken()).toEqual([])
		expect(await account()).toEqual({ error: 'Unauthorized, invalid token' })
	})
})

describe('dashboard reads', () => {
	it('answers plain objects with real dates, which React can send to the browser', async () => {
		await deliver(subscriptionEvent('subscription_created'))
		const found = await getSubscriptionFromUserId()
		expect(found.plan.createdAt).toBeInstanceOf(Date)
		const [plan] = await getPlans('month')
		for (const object of [found, found.plan, plan]) {
			expect(Object.getPrototypeOf(object)).toBe(Object.prototype)
		}
	})

	it('reads the credits, the customer id and the balance over time', async () => {
		expect(await getCreditsFromUserId()).toBe(0)
		expect(await getCustomerIdFromUser()).toBeNull()
		await deliver(subscriptionEvent('subscription_created'))
		await User.where({ clerkId: 'owner' }).updateFirst({ customerId: null })
		expect(await getCustomerIdFromUser()).toBe('42')
		expect(await getCustomerIdFromUser()).toBe(42)

		const usedAt = new Date('2026-12-01T10:20:30.123Z')
		await Usage.create({ currentCredits: 9, userId: 'owner', used: -1, usedAt })
		expect(await getUsageForUser()).toEqual([{ dateHour: '2026-12-01T10', creditsLeft: 9, fullDate: usedAt }])
	})

	it('adds then updates the plans of the shop', async () => {
		const prices = unit_price => [{ attributes: { usage_aggregation: null, package_size: 50, unit_price } }]
		listProducts.mockResolvedValue([
			{ relationships: { variants: { data: [{ id: 'pack' }] } }, attributes: { name: 'Refill' } },
		])
		getVariant.mockResolvedValue({
			data: { attributes: { is_subscription: false, description: null, product_id: 12, name: 'Pack' } },
		})
		listPrice.mockResolvedValue(prices(500))
		await syncPlans()
		const before = await Plan.where({ variantId: 'pack' }).first()
		expect(before).toMatchObject({ billingCycle: null, productId: '12', packageSize: 50, price: 500 })

		listPrice.mockResolvedValue(prices(600))
		await syncPlans()
		expect(await Plan.where({ variantId: 'pack' }).first()).toEqual({ ...before, price: 600 })
	})
})
