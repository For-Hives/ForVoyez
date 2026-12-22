// Which requests go through the Clerk proxy (src/proxy.js), with the matcher
// compiled by Next itself.
// @vitest-environment node

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'
import { describe, expect, it } from 'vitest'
import { config } from '@/proxy'

const matches = url => unstable_doesMiddlewareMatch({ url: `http://localhost${url}`, config })

describe('Clerk proxy matcher', () => {
	it.each([
		'/',
		'/app',
		'/app/tokens',
		'/app/playground',
		'/app/legals/terms',
		'/sign-in',
		'/sign-up/verify',
		'/profile',
		'/contact',
		'/wordpress-plugin',
		'/apidoc',
		'/this-page-does-not-exist',
	])('runs on the page %s (and on its server actions)', url => {
		expect(matches(url)).toBe(true)
	})

	it('runs on a server action POST to a dashboard page', () => {
		expect(
			unstable_doesMiddlewareMatch({
				headers: { 'next-action': 'abc123' },
				url: 'http://localhost/app/tokens',
				config,
			})
		).toBe(true)
	})

	// The API authenticates with its own API keys, HMAC or secret and never
	// calls Clerk: Clerk would only try to verify the API key as a session.
	it.each(['/api', '/api/describe', '/api/tokens', '/api/webhook', '/api/sync', '/api/sync?true=true', '/api/unknown'])(
		'skips the API route %s',
		url => {
			expect(matches(url)).toBe(false)
		}
	)

	it.each(['/_next/static/chunks/main.js', '/logo/logo.webp', '/favicon.ico'])('skips the static file %s', url => {
		expect(matches(url)).toBe(false)
	})

	// Only for its size: the proxy does not call Clerk there
	it.each(['/contact.x', '/_next/foo', '/api/nope', '/contact'])('runs on a POST with a form to %s', url => {
		for (const headers of [{ 'content-type': 'multipart/form-data; boundary=x' }, { 'next-action': 'abc123' }]) {
			expect(unstable_doesMiddlewareMatch({ url: `http://localhost${url}`, headers, config })).toBe(true)
		}
	})

	it('leaves /api/describe to its own limit, and the JSON of the webhook alone', () => {
		const image = { 'content-type': 'multipart/form-data; boundary=x' }
		const json = { 'content-type': 'application/json' }
		expect(unstable_doesMiddlewareMatch({ url: 'http://localhost/api/describe', headers: image, config })).toBe(false)
		expect(unstable_doesMiddlewareMatch({ url: 'http://localhost/api/webhook', headers: json, config })).toBe(false)
	})

	// Clerk's auth() and currentUser() throw when the proxy did not run
	it('no API route uses Clerk', () => {
		const apiDir = path.resolve(__dirname, '../../../src/app/api')
		const routes = readdirSync(apiDir, { recursive: true }).filter(file => file.endsWith('.js'))

		expect(routes.length).toBeGreaterThanOrEqual(4)
		for (const route of routes) {
			expect(readFileSync(path.join(apiDir, route), 'utf8')).not.toMatch(/@clerk\/|\bauth\(\)|currentUser\(/)
		}
	})
})
