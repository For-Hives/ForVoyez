// @vitest-environment node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { connection } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/health/route'

vi.mock('next/server', () => ({ connection: vi.fn() }))

describe('GET /api/health', () => {
	beforeEach(() => {
		vi.resetAllMocks()
	})

	it('answers 200 with a fixed body that is never cached', async () => {
		const response = await GET()

		expect(response.status).toBe(200)
		expect(response.headers.get('cache-control')).toBe('no-store')
		expect(await response.json()).toEqual({ status: 'ok' })
	})

	// With cacheComponents, a handler that answers before waiting for a request
	// is prerendered: the probe would be served from the build, not by the server.
	it('waits for a request before answering', async () => {
		connection.mockRejectedValue(new Error('prerender interrupted: no request yet'))

		await expect(GET()).rejects.toThrow('prerender interrupted')
	})

	// The probe must keep answering when the database, Clerk, OpenAI or Lemon
	// Squeezy is down: a deploy would otherwise be refused for an outage elsewhere.
	it('depends on nothing but the server itself', () => {
		const source = readFileSync(path.resolve(__dirname, '../../../src/app/api/health/route.js'), 'utf8')
		const imports = [...source.matchAll(/from '([^']+)'/g)].map(match => match[1])

		expect(imports).toEqual(['next/server'])
		expect(source).not.toMatch(/process\.env/)
	})
})
