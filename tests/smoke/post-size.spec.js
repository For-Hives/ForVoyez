// The 1 MB limit of a POST (src/proxy.js) on the production build: the matcher,
// compiled by Next, decides whether the proxy sees the request at all.
const http = require('node:http')
const { expect, test } = require('@playwright/test')

const MB = 1024 * 1024

// Sends a body of `size` bytes and gives the status. The server can answer, then
// close the connection, before it has read everything.
function post(baseURL, path, { headers, size = 3 * MB }) {
	return new Promise((resolve, reject) => {
		const request = http.request(new URL(path, baseURL), { headers, method: 'POST' }, response => {
			response.resume()
			resolve(response.statusCode)
		})
		request.on('error', reject)
		request.end(Buffer.alloc(size, 'a'))
	})
}

const MULTIPART = { 'content-type': 'multipart/form-data; boundary=x' }
const sized = (headers, size = 3 * MB) => ({ ...headers, 'content-length': String(size) })
const CHUNKED = { ...MULTIPART, 'transfer-encoding': 'chunked' }

for (const path of ['/contact', '/contact.x', '/_next/foo', '/_nextfoo', '/api/nope', '/api/webhook']) {
	test(`refuses a form of 3 MB on ${path}`, async ({ baseURL }) => {
		expect(await post(baseURL, path, { headers: sized(MULTIPART) })).toBe(413)
		expect(await post(baseURL, path, { headers: CHUNKED })).toBe(413)
		expect(await post(baseURL, path, { headers: sized({ 'next-action': 'abc', 'content-type': 'text/plain' }) })).toBe(
			413
		)
	})
}

test('leaves the public API to its own limits', async ({ baseURL }) => {
	expect(await post(baseURL, '/api/describe', { headers: sized(MULTIPART) })).toBe(401)
	expect(await post(baseURL, '/api/describe', { headers: CHUNKED })).toBe(401)
	// Next sends the address with a slash to the one without, whatever the size
	expect(await post(baseURL, '/api/describe/', { headers: sized(MULTIPART) })).toBe(308)
})
