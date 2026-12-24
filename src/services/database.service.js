// Server-only data access. This module is NOT a server action module (no
// 'use server'): client components go through the dedicated, auth-checked
// actions in `src/app/actions/app/` instead of importing it.
import { auth } from '@clerk/nextjs/server'
import { hashApiKey } from '@/helpers/apiKey'
import { DescriptionTooLongError } from '@/helpers/describeInput'
import { forEachInSequence } from '@/helpers/forEachInSequence'
import { createRateLimiter } from '@/helpers/rateLimit'
import { requireRow } from '@/helpers/requireRow'
import { getVariant, listPrice, listProducts } from '@/services/lemonsqueezy.service'
import { logger } from '@/services/logger.service'
import { db } from '@/services/prisma.service'

import 'server-only'

// Preserve parseInt's existing hexadecimal detection when making the radix explicit.
const HEX_PRICE = /^\s*[+-]?0x/i

export class NoCreditsLeftError extends Error {
	constructor() {
		super('No credits left')
		this.name = 'NoCreditsLeftError'
	}
}

export class TooManyTooLongDescriptionsError extends Error {
	constructor() {
		super(
			'Too many requests failed because the schema needs a longer answer than the API can return. Ask for fewer or shorter fields, and try again in an hour'
		)
		this.name = 'TooManyTooLongDescriptionsError'
	}
}

// A too long answer is refunded, but the model has run to its output cap and
// that call is paid. Without a limit, one credit pays for any number of them.
const tooLongDescriptions = createRateLimiter({ windowMs: 60 * 60 * 1000, limit: 20 })

/**
 * Charges one credit to `userId` for the result of `work`.
 *
 * The credit is reserved atomically before `work` runs (a single
 * `UPDATE ... WHERE credits >= 1`), so parallel requests can never spend the
 * same credit twice nor push the balance below zero. If `work` throws, the
 * credit is refunded and the error is rethrown. The `Usage` row is only
 * written once `work` succeeded.
 *
 * @param {string} userId - Clerk user id (User.clerkId)
 * @param {{ reason: string, tokenId?: string | null }} usage - Usage row fields
 * @param {() => Promise<T>} work - the paid operation
 * @returns {Promise<T>} the result of `work`
 * @throws {NoCreditsLeftError} when the user has no credit left
 * @throws {TooManyTooLongDescriptionsError} after 20 too long answers in an hour
 * @template T
 */
export async function chargeOneCredit(userId, { tokenId = null, reason }, work) {
	if (tooLongDescriptions.isOver(userId)) {
		throw new TooManyTooLongDescriptionsError()
	}

	const [reserved, userAfterReservation] = await db.transaction(async tx => [
		await tx.orm.public.User.where({ clerkId: userId })
			.where(user => user.credits.gte(1))
			.updateAndCount((user, { fns }) => ({ credits: fns.subtract(user.credits, 1) })),
		await tx.orm.public.User.where({ clerkId: userId }).select('credits').first(),
	])

	if (reserved === 0) {
		throw new NoCreditsLeftError()
	}

	let result
	try {
		result = await work()
	} catch (error) {
		await refundOneCredit(userId)
		if (error instanceof DescriptionTooLongError) tooLongDescriptions(userId)
		throw error
	}

	// Same transaction as the decrement: the row was locked, so this is exactly
	// the balance right after this request's reservation.
	const currentCredits = userAfterReservation.credits
	try {
		await db.orm.public.Usage.create({
			previousCredits: currentCredits + 1,
			currentCredits,
			userId: userId,
			used: -1,
			tokenId,
			reason,
		})
	} catch (error) {
		// The work succeeded and the credit is spent: do not fail the request
		// because the usage log could not be written.
		console.error(`Failed to record usage for user ${userId}:`, error.message)
	}

	logger.info(`User ${userId} used 1 credit`)
	return result
}

// The Token row of an API key, found by its hash. A key without a hash was
// created by the previous version of the app while this one was being deployed:
// it is found by its value, as before.
async function findTokenByKey(jwt, client = db) {
	return (
		(await client.orm.public.Token.where({ jwtHash: hashApiKey(jwt) }).first()) ??
		(await client.orm.public.Token.where({ jwt }).first())
	)
}

// Function to find the API token behind a verified JWT. Returns the Token row
// only if it still exists (not deleted from the dashboard), belongs to
// `userId` and has not expired; null otherwise.
export async function findActiveApiToken(jwt, userId) {
	if (!(typeof jwt === 'string' && jwt.length > 0 && typeof userId === 'string' && userId.length > 0)) {
		return null
	}

	const token = await findTokenByKey(jwt)

	if (!token || token.userId !== userId) {
		return null
	}

	if (!(new Date(token.expiredAt) > new Date())) {
		return null
	}

	return token
}

// Function to retrieve the authenticated user's credits. No User row yet (the
// layout creates it on the very first visit) means no credits: 0, not undefined.
export async function getCreditsFromUserId() {
	const user = await getCurrentUser()

	const connectedUser = await db.orm.public.User.where({ clerkId: user.id }).first()

	return connectedUser?.credits ?? 0
}

/**
 * Returns the authenticated user as `{ id }` (the Clerk user id) only.
 *
 * Every caller only needs the id: `auth()` reads it from the session the Clerk
 * proxy already verified, while `currentUser()` would call the rate-limited
 * Clerk Backend API on every dashboard request.
 *
 * @returns {Promise<{ id: string }>}
 * @throws {Error} when the request is anonymous
 */
export async function getCurrentUser() {
	const { userId } = await auth()
	if (!userId) {
		throw new Error('User not authenticated')
	}
	return { id: userId }
}

// Function to retrieve the customer ID for the authenticated user
export async function getCustomerIdFromUser() {
	const user = await getCurrentUser()
	const userPrisma = await db.orm.public.User.where({ clerkId: user.id }).select('customerId').first()

	if (!userPrisma?.customerId) {
		const subscriptionClient = await db.orm.public.Subscription.where({ userId: user.id }).first()
		if (!subscriptionClient?.customerId) {
			return null
		}
		requireRow(
			await db.orm.public.User.where({ clerkId: subscriptionClient.userId }).updateFirst({
				customerId: Number(subscriptionClient.customerId),
			}),
			'User'
		)
		return subscriptionClient.customerId
	}
	return userPrisma?.customerId ?? null
}

// Function to retrieve plans from the database
export async function getPlans(filter = null) {
	const plans = await db.orm.public.Plan.all()
	if (filter) {
		return plans.filter(plan => plan.billingCycle === filter)
	}
	return plans
}

// Function to retrieve the authenticated user's subscription
export async function getSubscriptionFromUserId() {
	const user = await getCurrentUser()

	return db.orm.public.Subscription.where({ userId: user.id }).include('plan').first()
}

// Function to retrieve API usage by token for the authenticated user
export async function getUsageByToken() {
	const user = await getCurrentUser()

	// only the charged operations (used: -1): purchases and renewals add credits
	// without a token and are not "Playground" uses
	const usageData = await db.orm.public.Usage.where({ userId: user.id })
		.where(usage => usage.used.lt(0))
		.include('token')
		.all()

	const usageByToken = usageData.reduce((acc, usage) => {
		const tokenName = usage.token?.name ?? 'Playground'
		acc[tokenName] = (acc[tokenName] ?? 0) + 1
		return acc
	}, Object.create(null))

	return Object.entries(usageByToken).map(([token, used]) => ({ token, used }))
}

// Function to retrieve the authenticated user's balance over time: one point
// per hour, the balance right after the last operation of that hour. It does
// not depend on the current balance, so a user at 0 credits keeps their history.
export async function getUsageForUser() {
	const user = await getCurrentUser()

	const usageData = await db.orm.public.Usage.where({ userId: user.id })
		.orderBy(usage => usage.usedAt.asc())
		.all()

	const hourlyCreditsLeft = {}

	for (const usage of usageData) {
		const dateHour = usage.usedAt.toISOString().slice(0, 13)

		// rows are sorted, so the last one of the hour wins. currentCredits is
		// the balance after the operation (previousCredits the one before it).
		// Two overlapping API calls can end in the reverse order of their
		// balances (usedAt is set once the work is done), so the last point may
		// lag behind the real balance, which the page shows next to the chart.
		hourlyCreditsLeft[dateHour] = {
			creditsLeft: usage.currentCredits,
			fullDate: usage.usedAt,
			dateHour,
		}
	}

	return Object.values(hourlyCreditsLeft)
}

// Function to sync product variants with the Plan model in the database
export async function syncPlans() {
	async function _addVariant(variant) {
		if (!variant.variantId) {
			console.error('Variant ID is undefined for variant:', variant)
			return
		}
		await db.orm.public.Plan.upsert({ conflictOn: ['variantId'], update: variant, create: variant })
	}

	try {
		const allProducts = await listProducts()
		const allVariants = []

		await forEachInSequence(allProducts, async product => {
			if (!product?.relationships?.variants?.data) {
				return
			}

			const productVariants = product.relationships.variants.data
			await forEachInSequence(productVariants, async variant => {
				const variantDetails = await getVariant(variant.id)
				if (!variantDetails?.data?.attributes) {
					return
				}

				allVariants.push({
					...variantDetails.data.attributes,
					productName: product.attributes.name,
					variantId: variant.id,
				})
			})
		})

		const refillVariants = allVariants.filter(v => !v.is_subscription && v.name !== 'Default')

		const baseVariants = allVariants.filter(v => v.is_subscription && v.name !== 'Default')

		await forEachInSequence(refillVariants, async variant => {
			const variantPriceObject = await listPrice(variant.variantId)
			const currentPriceObj = variantPriceObject?.[0]

			if (!currentPriceObj?.attributes) {
				console.error('Price object is missing attributes:', currentPriceObj)
				return
			}

			const isUsageBased = currentPriceObj.attributes.usage_aggregation !== null
			const interval = variant.is_subscription ? currentPriceObj?.attributes.renewal_interval_unit : null
			const packageSize = currentPriceObj.attributes.package_size
			const price = isUsageBased ? currentPriceObj.attributes.unit_price_decimal : currentPriceObj.attributes.unit_price
			const priceString = price?.toString() ?? ''

			await _addVariant({
				productId: variant.product_id.toString(),
				description: variant.description,
				productName: variant.productName,
				variantId: variant.variantId,
				price: parseInt(priceString, HEX_PRICE.test(priceString) ? 16 : 10),
				billingCycle: interval,
				variantEnabled: true,
				name: variant.name,
				packageSize,
			})
		})
		logger.info('refills variants are synced')

		await forEachInSequence(baseVariants, async variant => {
			const variantPriceObject = await listPrice(variant.variantId)
			const currentPriceObj = variantPriceObject?.[0]

			if (!currentPriceObj?.attributes) {
				console.error('Price object is missing attributes:', currentPriceObj)
				return
			}

			const isUsageBased = currentPriceObj.attributes.usage_aggregation !== null
			const interval = variant.is_subscription ? currentPriceObj?.attributes.renewal_interval_unit : null
			const packageSize = currentPriceObj.attributes.package_size
			const price = isUsageBased ? currentPriceObj.attributes.unit_price_decimal : currentPriceObj.attributes.unit_price
			const priceString = price?.toString() ?? ''

			await _addVariant({
				productId: variant.product_id.toString(),
				description: variant.description,
				productName: variant.productName,
				variantId: variant.variantId,
				price: parseInt(priceString, HEX_PRICE.test(priceString) ? 16 : 10),
				name: variant.productName,
				billingCycle: interval,
				variantEnabled: true,
				packageSize,
			})
		})
		logger.info('base variants are synced')

		return refillVariants
	} catch (error) {
		console.error('Error syncing plans:', error)
		throw error
	}
}

// Function to add (or remove, when negative) credits for the specified user.
// The balance change is a single atomic `credits = credits + n` update. Pass
// a transaction as `client` to commit the credits and their Usage row
// together with other writes (see processWebhook).
export async function updateCredits(userId, credits, tokenJwt, reason, client = db) {
	if (!Number.isSafeInteger(credits)) {
		throw new Error('Invalid credits value')
	}

	const user = await client.orm.public.User.where({ clerkId: userId }).select('clerkId').first()

	if (!user) {
		throw new Error('User not found')
	}

	const updatedUser = requireRow(
		await client.orm.public.User.where({ clerkId: userId })
			.select('credits')
			.updateFirst((row, { fns }) => ({ credits: fns.add(row.credits, credits) })),
		'User'
	)

	const currentCredits = updatedUser.credits
	const previousCredits = currentCredits - credits

	let token = null
	if (tokenJwt) {
		token = await findTokenByKey(tokenJwt, client)
	}

	await client.orm.public.Usage.create({
		previousCredits: previousCredits,
		currentCredits: currentCredits,
		tokenId: token?.id,
		userId: userId,
		used: credits,
		reason,
	})
}

async function refundOneCredit(userId) {
	try {
		requireRow(
			await db.orm.public.User.where({ clerkId: userId }).updateFirst((user, { fns }) => ({
				credits: fns.add(user.credits, 1),
			})),
			'User'
		)
	} catch (error) {
		console.error(`Failed to refund 1 credit to user ${userId}:`, error.message)
	}
}
