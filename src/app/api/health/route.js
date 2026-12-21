import { connection } from 'next/server'

/**
 * Liveness probe for the health check of a deploy (Coolify runs it inside the
 * new container and keeps the previous one when it fails).
 * No secret, no database, no third party: it only says that this server
 * answers. Like the rest of /api, it does not go through the Clerk proxy.
 */
export async function GET() {
	// Answered by the running server on every call. With cacheComponents, a GET
	// handler that does not wait for a request is prerendered at build time.
	await connection()

	return Response.json({ status: 'ok' }, { headers: { 'Cache-Control': 'no-store' } })
}
