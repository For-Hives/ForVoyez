import { auth } from '@clerk/nextjs/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createToken, deleteToken, getAllToken } from '@/app/actions/tokens/TokensCRUD'
import { hashApiKey } from '@/helpers/apiKey'
import { generateJwt } from '@/services/jwt.service'

vi.mock('@clerk/nextjs/server')
vi.mock('@/services/jwt.service')

import { prisma } from '/tests/unit/mocks/prisma.mock'

vi.mock('@/services/prisma.service', async () => {
	const actual = await vi.importActual('/tests/unit/mocks/prisma.mock')
	return {
		...actual,
	}
})
describe('TokensCRUD', () => {
	beforeEach(() => {
		vi.resetAllMocks()
	})

	const mockUser = { id: 'user123' }

	describe('createToken', () => {
		it('should throw an error if the user is not authenticated', async () => {
			auth.mockResolvedValue({ userId: null })

			await expect(
				createToken({
					createdAt: new Date(),
					expiredAt: new Date(Date.now() + 86400000),
					name: 'test',
				})
			).rejects.toThrow('You must be logged in to create a token')
		})

		it('should refuse a key over the limit of one account, without signing it', async () => {
			auth.mockResolvedValue({ userId: mockUser.id })
			prisma.token.count.mockResolvedValue(100)

			await expect(
				createToken({
					createdAt: new Date(),
					expiredAt: new Date(Date.now() + 86400000),
					name: 'test',
				})
			).rejects.toThrow('You can have at most 100 API keys, delete one first')

			expect(prisma.token.count).toHaveBeenCalledWith({ where: { userId: mockUser.id } })
			expect(generateJwt).not.toHaveBeenCalled()
			expect(prisma.token.create).not.toHaveBeenCalled()
		})

		it('should create a new token and return it with a shortened JWT', async () => {
			const mockToken = {
				createdAt: new Date(),
				expiredAt: new Date(Date.now() + 86400000),
				name: 'test',
			}
			const mockJwt = 'jwtTokenString'
			const mockResult = {
				id: 'token123',
				...mockToken,
				userId: mockUser.id,
				jwt: mockJwt,
			}

			auth.mockResolvedValue({ userId: mockUser.id })
			generateJwt.mockResolvedValue(mockJwt)
			prisma.token.create.mockResolvedValue(mockResult)

			const result = await createToken(mockToken)

			expect(result).toEqual({
				id: 'token123',
				jwt: mockJwt,
				jwt_shortened: 'jwtTo*****tring',
			})
			expect(prisma.token.create).toHaveBeenCalledWith({
				data: {
					createdAt: mockToken.createdAt,
					expiredAt: mockToken.expiredAt,
					name: mockToken.name,
					userId: mockUser.id,
					jwt: mockJwt,
					jwtHash: hashApiKey(mockJwt),
					jwtPreview: 'jwtTo*****tring',
				},
			})
		})
	})

	describe('getAllToken', () => {
		it('should throw an error if the user is not authenticated', async () => {
			auth.mockResolvedValue({ userId: null })

			await expect(getAllToken()).rejects.toThrow('You must be logged in to view tokens')
		})

		it('should return all tokens for the authenticated user with shortened JWTs', async () => {
			const mockTokens = [
				{ userId: mockUser.id, jwt: 'jwtToken1', id: 'token1' },
				{ userId: mockUser.id, jwt: 'jwtToken2', id: 'token2' },
				// a key with its hash, the full value erased or not
				{ userId: mockUser.id, jwt: 'jwtToken3', jwtHash: 'hash3', jwtPreview: 'jwtTo*****oken3', id: 'token3' },
				{ userId: mockUser.id, jwt: null, jwtHash: 'hash4', jwtPreview: 'jwtTo*****oken4', id: 'token4' },
			]

			auth.mockResolvedValue({ userId: mockUser.id })
			prisma.token.findMany.mockResolvedValue(mockTokens)

			const result = await getAllToken()

			expect(result).toEqual([
				{ ...mockTokens[0], jwt: 'jwtTo*****oken1' },
				{ ...mockTokens[1], jwt: 'jwtTo*****oken2' },
				{ userId: mockUser.id, jwt: 'jwtTo*****oken3', id: 'token3' },
				{ userId: mockUser.id, jwt: 'jwtTo*****oken4', id: 'token4' },
			])
			expect(prisma.token.findMany).toHaveBeenCalledWith({
				where: {
					userId: mockUser.id,
				},
			})
		})
	})

	describe('deleteToken', () => {
		it('should throw an error if the user is not authenticated', async () => {
			auth.mockResolvedValue({ userId: null })

			await expect(deleteToken('token123')).rejects.toThrow('You must be logged in to delete a token')
		})

		it('should throw an error if the token does not belong to the authenticated user', async () => {
			const mockToken = { userId: 'differentUser', id: 'token123' }

			auth.mockResolvedValue({ userId: mockUser.id })
			prisma.token.findUnique.mockResolvedValue(mockToken)

			await expect(deleteToken('token123')).rejects.toThrow('You do not have permission to delete this token')
		})

		it('should delete the token if it belongs to the authenticated user', async () => {
			const mockToken = { userId: mockUser.id, id: 'token123' }

			auth.mockResolvedValue({ userId: mockUser.id })
			prisma.token.findUnique.mockResolvedValue(mockToken)
			prisma.token.delete.mockResolvedValue(mockToken)

			const result = await deleteToken('token123')

			expect(result).toEqual(mockToken)
			expect(prisma.token.delete).toHaveBeenCalledWith({
				where: { id: 'token123', userId: mockUser.id },
				select: { id: true },
			})
		})
	})
})

describe('token action malformed inputs', () => {
	beforeEach(() => {
		vi.resetAllMocks()
		auth.mockResolvedValue({ userId: 'owner' })
	})

	it.each([null, undefined, false, 0, [], {}, { name: 'key', createdAt: 'invalid', expiredAt: 'invalid' }])(
		'validates creation %j before signing or storing a key',
		async input => {
			await expect(createToken(input)).rejects.toThrow('Invalid token input')
			expect(generateJwt).not.toHaveBeenCalled()
			expect(prisma.token.create).not.toHaveBeenCalled()
		}
	)

	it.each([null, undefined, false, 0, [], {}, '', '  '])('validates deletion %j before storage', async id => {
		await expect(deleteToken(id)).rejects.toThrow('Invalid token id')
		expect(prisma.token.findUnique).not.toHaveBeenCalled()
		expect(prisma.token.delete).not.toHaveBeenCalled()
	})

	it('refuses a missing token without deleting anything', async () => {
		prisma.token.findUnique.mockResolvedValue(null)
		await expect(deleteToken('missing')).rejects.toThrow('permission')
		expect(prisma.token.delete).not.toHaveBeenCalled()
	})

	it('handles an empty token list and missing legacy JWT values', async () => {
		prisma.token.findMany.mockResolvedValue([])
		await expect(getAllToken()).resolves.toEqual([])
		prisma.token.findMany.mockResolvedValue([{ id: 'legacy', jwt: null }])
		await expect(getAllToken()).resolves.toEqual([{ id: 'legacy', jwt: '' }])
	})
})
