// A plan description comes from the Lemon Squeezy dashboard through /api/sync
// and is written with dangerouslySetInnerHTML on the landing page and in the
// dashboard: nothing in it may run in the browser.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { safePlanDescription } from '@/helpers/planDescription'

// what the browser builds from the description, in the <p> of a pricing card
function rendered(description) {
	const card = document.createElement('p')
	card.innerHTML = safePlanDescription(description)
	return card
}

describe('safePlanDescription', () => {
	it.each([
		// the descriptions of the seed, in the format Lemon Squeezy stores
		'<p>Perfect for small projects, freelancers, and personal use.</p>',
		'<p>Ideal for growing businesses, automatic tools and advanced users.</p>',
		'<p>One <strong>bold</strong> and one <em>italic</em> word</p><ul><li><p>first</p></li><li><p>second</p></li></ul>',
		'Plain text, 5 &lt; 6 &amp; no tag',
		'',
	])('leaves the formatting Lemon Squeezy writes as it is: %s', description => {
		expect(safePlanDescription(description)).toBe(description)
	})

	it('gives an empty description when there is none', () => {
		expect(safePlanDescription(null)).toBe('')
		expect(safePlanDescription(undefined)).toBe('')
	})

	it('drops the attributes of a formatting tag', () => {
		expect(safePlanDescription('<p class="x" style="position:fixed" onclick="alert(1)">Text</p>')).toBe('<p>Text</p>')
		expect(safePlanDescription('<BR/><Strong data-x="1">A</Strong>')).toBe('<br><strong>A</strong>')
	})

	it('keeps a link to a web address, and nothing else of it', () => {
		expect(
			safePlanDescription('<a class="x" href="https://doc.forvoyez.com/?a=1&b=2" onclick="alert(1)">Docs</a>')
		).toBe('<a href="https://doc.forvoyez.com/?a=1&b=2" rel="noopener noreferrer nofollow" target="_blank">Docs</a>')
	})

	it.each([
		'<a href="javascript:alert(1)">x</a>',
		'<a href=" JaVaScRiPt:alert(1)">x</a>',
		'<a href="&#106;avascript:alert(1)">x</a>',
		'<a href="data:text/html,<script>alert(1)</script>">x</a>',
		'<a href=javascript:alert(1)>x</a>',
		'<a href=\'https://a.b/" onmouseover="alert(1)\'>x</a>',
		'<a href="https://a.b/ onmouseover=alert(1)">x</a>',
	])('removes the address of the link %s', description => {
		const links = rendered(description).querySelectorAll('a')

		for (const link of links) {
			expect(link.getAttributeNames()).toEqual([])
		}
	})

	it.each([
		'<script>alert(1)</script>',
		'<p>Text</p><script src="https://evil.example/x.js"></script>',
		'<img src=x onerror=alert(1)>',
		'<img src=x onerror=alert(1)',
		'<svg onload=alert(1)><circle /></svg>',
		'<svg><script>alert(1)</script></svg>',
		'<iframe src="javascript:alert(1)"></iframe>',
		'<p onmouseover="alert(1)">Text</p>',
		'<p title="a>b" onclick=alert(1)>Text</p>',
		'<p <img src=x onerror=alert(1)>>Text</p>',
		'<<script>script>alert(1)<</script>/script>',
		'<scr<script>ipt>alert(1)</scr</script>ipt>',
		'<style>@import "https://evil.example/x.css";</style>',
		'<form action="https://evil.example"><input name="password"><button>Sign in</button></form>',
		'<object data="https://evil.example/x.swf"></object><embed src="https://evil.example/x.swf">',
		'<math><mtext><script>alert(1)</script></mtext></math>',
		'<!--><img src=x onerror=alert(1)>-->',
		'<meta http-equiv="refresh" content="0;url=https://evil.example">',
		'<base href="https://evil.example/">',
		'<link rel="stylesheet" href="https://evil.example/x.css">',
		'</p><script>alert(1)</script>',
	])('leaves nothing that runs or loads in %s', description => {
		const card = rendered(description)

		for (const element of card.querySelectorAll('*')) {
			expect(['a', 'p', 'strong', 'em', 'ul', 'li', 'br', 'span']).toContain(element.localName)
			expect(element.getAttributeNames()).toEqual([])
		}
	})

	it('keeps the text of a tag it drops', () => {
		expect(rendered('<div><p>250 credits</p><script>alert(1)</script></div>').textContent).toBe('250 creditsalert(1)')
	})

	it('reads a long hostile description in a time proportional to its length', () => {
		const started = performance.now()
		safePlanDescription('<a '.repeat(200000))
		safePlanDescription('<a href='.repeat(100000))

		expect(performance.now() - started).toBeLessThan(1000)
	})
})

describe('plan descriptions in the components', () => {
	const sources = path.resolve(__dirname, '../../../src')

	function listFiles(directory) {
		return readdirSync(directory).flatMap(entry => {
			const full = path.join(directory, entry)
			return statSync(full).isDirectory() ? listFiles(full) : [full]
		})
	}

	it('never writes raw HTML without cleaning it first', () => {
		const written = listFiles(sources)
			.filter(file => file.endsWith('.js'))
			.flatMap(file => readFileSync(file, 'utf8').match(/__html:[^\n}]*/g) ?? [])

		expect(written).toHaveLength(3)
		for (const html of written) {
			expect(html.trim()).toMatch(/^__html: safePlanDescription\(tier\.description\),?$/)
		}
	})
})
