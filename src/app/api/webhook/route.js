import { createHmac, timingSafeEqual } from 'node:crypto'
import { logger } from '@/services/logger.service'
import { trackWebhookOutcome } from '@/services/serverAnalytics.service'

import { getPlanLabel, processWebhook, saveWebhooks } from '@/services/webhook.service'

const WEBHOOK_SECRET = () => process.env.LEMON_SQUEEZY_WEBHOOK_SECRET

// Lemon Squeezy events weigh a few KB. This route is public and the signature
// is checked on the whole body, which has to fit in memory first.
const MAX_BODY_BYTES = 1024 * 1024

class PayloadTooLargeError extends Error {}

export async function POST(request) {
	let webhookId
	let eventName
	// a Lemon Squeezy test-mode event: processed like any other, never counted
	let testMode = false
	try {
		logger.info('webhook request received')
		const secret = WEBHOOK_SECRET()
		if (!secret) {
			console.error('Lemon Squeezy Webhook Secret not set in .env')
			return new Response('Lemon Squeezy Webhook Secret not set in .env', {
				status: 500,
			})
		}

		// check if the request come from lemonsqueezy servers #Security
		const rawBody = await readBody(request)

		const hmac = createHmac('sha256', secret)
		const digest = Buffer.from(hmac.update(rawBody).digest('hex'), 'utf8')
		const signature = Buffer.from(request.headers.get('X-Signature') ?? '', 'utf8')

		// timingSafeEqual throws when the lengths differ
		if (digest.length !== signature.length || !timingSafeEqual(digest, signature)) {
			console.error('webhook not authorized')
			return new Response(`Webhook not authorized`, {
				status: 401,
			})
		}

		const payload = parseJson(rawBody)
		if (!isStorable(payload)) {
			console.error(`webhook rejected: malformed payload (event ${String(payload?.meta?.event_name)})`)
			return new Response('Malformed webhook payload', {
				status: 400,
			})
		}
		eventName = payload.meta.event_name
		testMode = payload.meta.test_mode === true

		// Store the event (each delivery is kept, processed or not)
		webhookId = await saveWebhooks(payload)
	} catch (error) {
		if (error instanceof PayloadTooLargeError) {
			console.error('webhook rejected: body too large')
			return new Response('Payload Too Large', {
				status: 413,
			})
		}
		// never log the body: it contains the customer's name and email (and
		// Prisma/JSON errors can quote it), so only log the error kind
		console.error('Webhook error:', error.code ?? error.sqlState ?? error.name)
		return new Response('Webhook error', {
			status: 500,
		})
	}

	// Processing is idempotent (a delivery of an event already processed is
	// skipped) and all-or-nothing: on failure, answer an error so Lemon
	// Squeezy retries the delivery.
	let processed = false
	// what the event did, when this delivery is the one that processed it
	let outcome = null
	try {
		processed = await processWebhook(webhookId, done => {
			outcome = done
		})
	} catch (error) {
		// processWebhook records processing errors itself: this one could not
		// even be recorded (database unreachable...)
		console.error(`webhook ${webhookId} (${eventName}) error:`, error.code ?? error.sqlState ?? error.name)
	}

	if (!processed) {
		console.error(
			`webhook ${webhookId} (${eventName}) not processed, answering 500 so Lemon Squeezy retries it; the error is in WebhookEvent.processingError`
		)
		return new Response('Webhook processing failed', {
			status: 500,
		})
	}

	// A purchase happens on Lemon Squeezy's checkout, which the browser tracker
	// never sees: count it from here (anonymous, sent after the response).
	// Never for a duplicate delivery, which would count it twice, nor for a
	// test-mode purchase, which is not a sale.
	if (outcome && !testMode) {
		trackWebhookOutcome(request, outcome, getPlanLabel)
	}

	return new Response('Success!', {
		status: 200,
	})
}

// True when the Lemon Squeezy event has what is needed to store it: its name,
// its data and the Clerk user id its checkout carries (`custom_data`, set by
// getCheckoutsLinks).
function isStorable(payload) {
	return (
		typeof payload?.meta?.event_name === 'string' &&
		typeof payload.meta.custom_data?.user_id === 'string' &&
		payload.meta.custom_data.user_id !== '' &&
		typeof payload.data?.attributes === 'object' &&
		payload.data.attributes !== null
	)
}

// The body as text, at most MAX_BODY_BYTES: a declared length is checked before
// reading anything, and a body sent without one (chunked) is counted while it is
// read. Leaving the loop cancels the rest of the upload.
async function readBody(request) {
	if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
		throw new PayloadTooLargeError()
	}
	if (!request.body) {
		return ''
	}

	const chunks = []
	let size = 0
	for await (const chunk of request.body) {
		size += chunk.byteLength
		if (size > MAX_BODY_BYTES) {
			throw new PayloadTooLargeError()
		}
		chunks.push(chunk)
	}
	return new Response(new Blob(chunks)).text()
}

function parseJson(rawBody) {
	try {
		return JSON.parse(rawBody)
	} catch {
		return null
	}
}
