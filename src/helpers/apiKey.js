import { createHash } from 'node:crypto'

// What the database needs to recognise an API key without holding it. A plain
// SHA-256 is enough: the key ends with a 256-bit signature, nobody can guess it.
// Same result as the SQL of the migration 20261224100000_token_hash.
export function hashApiKey(key) {
	return createHash('sha256').update(key).digest('hex')
}

// What the dashboard shows of a key: its first 5 and its last 5 characters.
export function previewApiKey(key) {
	if (!key) return ''
	return `${key.slice(0, 5)}*****${key.slice(-5)}`
}
