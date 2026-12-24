'use server'

import { auth } from '@clerk/nextjs/server'

import { requireRow } from '@/helpers/requireRow'
import { parseTokenInput, requireTokenId } from '@/helpers/tokenInput'
import { generateJwt } from '@/services/jwt.service'
import { db } from '@/services/prisma.service'

// Far above what one account needs (one key per site), and each one is a row
// that a free account could otherwise add without limit.
const MAX_TOKENS_PER_USER = 100

export async function createToken(input) {
	const userId = (await auth()).userId

	if (!userId) {
		throw new Error('You must be logged in to create a token')
	}

	const token = parseTokenInput(input)

	const { total } = await db.orm.public.Token.where({ userId }).aggregate(token => ({ total: token.count() }))
	if (total >= MAX_TOKENS_PER_USER) {
		throw new Error(`You can have at most ${MAX_TOKENS_PER_USER} API keys, delete one first`)
	}

	const jwt = await generateJwt({
		createdAt: token.createdAt,
		expiredAt: token.expiredAt,
		name: token.name,
		userId: userId,
	})

	const jwt_shortened = truncateToken(jwt)

	const result = await db.orm.public.Token.create({
		// the browser sends ISO dates, Prisma 8 only takes Date objects
		createdAt: new Date(token.createdAt),
		expiredAt: new Date(token.expiredAt),
		name: token.name,
		userId: userId,
		jwt: jwt,
	})

	return { ...result, jwt_shortened }
}

export async function deleteToken(tokenId) {
	const userId = (await auth()).userId

	if (!userId) {
		throw new Error('You must be logged in to delete a token')
	}

	requireTokenId(tokenId)

	const token = await db.orm.public.Token.where({ id: tokenId }).first()

	if (!token || token.userId !== userId) {
		throw new Error('You do not have permission to delete this token')
	}

	return requireRow(await db.orm.public.Token.where({ userId, id: tokenId }).deleteFirst(), 'Token')
}

export async function getAllToken() {
	const userId = (await auth()).userId

	if (!userId) {
		throw new Error('You must be logged in to view tokens')
	}

	const result = await db.orm.public.Token.where({ userId }).all()

	return result.map(token => ({
		...token,
		jwt: truncateToken(token.jwt),
	}))
}

function truncateToken(token) {
	if (!token) return ''
	// 	slice, and return the first 5 characters of the token string, then append '...', terminating the string with the 5 last characters.
	return `${token.slice(0, 5)}*****${token.slice(-5)}`
}
