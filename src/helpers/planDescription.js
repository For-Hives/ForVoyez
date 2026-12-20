// A plan description is HTML written in the Lemon Squeezy dashboard, copied
// as is by /api/sync and shown on the landing page and in the dashboard. Only
// the formatting below is kept: whoever can edit a product there (or holds the
// Lemon Squeezy API key) must not be able to run a script in a visitor's
// browser or in a signed-in session.
const FORMATTING_TAGS = new Set([
	'b',
	'blockquote',
	'br',
	'code',
	'em',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'hr',
	'i',
	'li',
	'ol',
	'p',
	's',
	'small',
	'span',
	'strong',
	'sub',
	'sup',
	'u',
	'ul',
])

// A tag stops at the next `<` as well: the scan stays linear on any input.
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^<>]*>/g
const HREF = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/i
// Nothing in it can close the attribute it is written back into.
const WEB_ADDRESS = /^https?:\/\/[^\s"'<>`]+$/i

const escapeText = text => text.replace(/</g, '&lt;').replace(/>/g, '&gt;')

// Every tag is rewritten from scratch, without its attributes (a link keeps
// its http(s) address only); a tag outside the list is dropped and its text
// stays. Whatever is left between two tags cannot open a tag any more.
export function safePlanDescription(description) {
	if (typeof description !== 'string') return ''

	let safe = ''
	let end = 0

	for (const tag of description.matchAll(TAG)) {
		safe += escapeText(description.slice(end, tag.index)) + rewriteTag(tag)
		end = tag.index + tag[0].length
	}

	return safe + escapeText(description.slice(end))
}

function rewriteTag([source, closing, rawName]) {
	const name = rawName.toLowerCase()

	if (name === 'a') {
		if (closing) return '</a>'
		const address = source.match(HREF)
		const href = (address?.[1] ?? address?.[2] ?? '').trim()
		return WEB_ADDRESS.test(href) ? `<a href="${href}" rel="noopener noreferrer nofollow" target="_blank">` : '<a>'
	}

	return FORMATTING_TAGS.has(name) ? `<${closing}${name}>` : ''
}
