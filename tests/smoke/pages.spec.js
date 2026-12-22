// Every public page of the production build, opened in a browser on a desktop
// and on a phone: an update merged on its own must not break one of them.
// Nothing leaves the machine: the third-party files are answered here, and a
// request to any other site fails the test.
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const path = require('node:path')
const { expect, test } = require('@playwright/test')
const { BILLING_PAGE, DASHBOARD_PAGES } = require('../e2e/dashboard-pages')
const { expectImagesLoaded, MOBILE, scrollThrough, watchPage } = require('../page-checks')

const heading = (level, name) => page => page.getByRole('heading', { exact: true, level, name })
// The forms of these pages come from the Clerk script, replaced here: only the
// page around them is checked. The e2e suites open the real ones.
const navigation = page => page.getByRole('navigation', { exact: true, name: 'Global' })

// `route` is the name in the build when it is not the address.
const PUBLIC_PAGES = [
	{
		visible: heading(1, 'Your WordPress images deserve better than empty alt text.'),
		title: 'ForVoyez - AI Alt Text for WordPress Images',
		path: '/',
	},
	{
		visible: heading(2, 'Need a hand with your WordPress images?'),
		title: 'WordPress Plugin Support | ForVoyez',
		path: '/contact',
	},
	{
		visible: heading(1, 'Image descriptions, handled right inside WordPress.'),
		title: 'WordPress Plugin - AI Alt Text Generator | ForVoyez',
		path: '/wordpress-plugin',
	},
	{
		title: 'Legal Information - ForVoyez | ForVoyez Dashboard',
		visible: heading(1, 'Legal Information'),
		path: '/app/legals',
	},
	{
		title: 'Terms of Service | Legal Information - ForVoyez',
		visible: heading(1, 'Terms of Service'),
		path: '/app/legals/terms',
	},
	{
		title: 'Privacy Policy | Legal Information - ForVoyez',
		visible: heading(1, 'Privacy Policy of ForVoyez'),
		path: '/app/legals/privacy-policy',
	},
	{
		title: 'Legal Notice | Legal Information - ForVoyez',
		visible: heading(1, 'Legal Notice'),
		path: '/app/legals/legal-notice',
	},
	{
		title: 'Sign In - ForVoyez | ForVoyez',
		route: '/sign-in/[[...sign-in]]',
		visible: navigation,
		path: '/sign-in',
	},
	{
		title: 'Sign Up - ForVoyez | ForVoyez',
		route: '/sign-up/[[...sign-up]]',
		visible: navigation,
		path: '/sign-up',
	},
	{
		route: '/profile/[[...user-profile]]',
		title: 'User Profile - ForVoyez | ForVoyez',
		visible: navigation,
		path: '/profile',
	},
	{
		title: 'ForVoyez - AI Alt Text for WordPress Images',
		visible: heading(1, 'Page not found'),
		path: '/this-page-does-not-exist',
		route: '/_not-found',
		status: 404,
	},
]

// The installed file, not a copy: it changes with the package.
const riveRequire = createRequire(require.resolve('@rive-app/react-canvas'))
const RIVE_WASM = riveRequire.resolve('@rive-app/canvas/rive.wasm')

// Clerk stays in its loading state: the page around the form is what is tested.
const CLERK_STUB = `
	window.Clerk ||= { load: () => new Promise(() => {}) }
	window.__internal_ClerkUICtor ||= class {}
`

const THIRD_PARTY_FILES = [
	{ url: /^https:\/\/umami\.wadefade\.fr\/script\.js$/, contentType: 'text/javascript', body: '' },
	{
		url: /^https:\/\/smoke\.clerk\.accounts\.dev\/npm\/@clerk\/[^?]+\.js$/,
		contentType: 'text/javascript',
		body: CLERK_STUB,
	},
	{
		url: /^https:\/\/unpkg\.com\/@rive-app\/canvas@[\d.]+\/rive\.wasm$/,
		contentType: 'application/wasm',
		path: RIVE_WASM,
	},
]

test.beforeEach(async ({ context, baseURL }) => {
	// Avoid Clerk's development-instance handshake; this is not a session cookie.
	await context.addCookies([{ name: '__clerk_db_jwt', value: 'anonymous-smoke-browser', url: baseURL }])
})

// watchPage, plus the console errors and the requests to an unknown site.
async function watchPublicPage(page, baseURL, { path: url, status = 200 }) {
	const problems = watchPage(page, baseURL)
	page.on('console', message => {
		if (message.type() !== 'error') return
		// Chromium reports the answer of the page itself
		const isExpectedStatus =
			status === 404 &&
			message.location().url === `${baseURL}${url}` &&
			message.text() === 'Failed to load resource: the server responded with a status of 404 (Not Found)'
		if (!isExpectedStatus) problems.push(`console: ${message.text()} (${message.location().url})`)
	})
	await page.route(
		address => address.origin !== baseURL,
		route => {
			const address = route.request().url()
			const file = THIRD_PARTY_FILES.find(candidate => candidate.url.test(address))
			if (!file) {
				problems.push(`request to another site: ${address}`)
				return route.abort()
			}
			const { contentType, body, path: filePath } = file
			return route.fulfill({ body, contentType, headers: { 'access-control-allow-origin': '*' }, path: filePath })
		}
	)
	return problems
}

for (const [device, options] of [
	['desktop', { viewport: { width: 1440, height: 900 } }],
	['mobile', MOBILE],
]) {
	test.describe(`Public pages (${device})`, () => {
		test.use(options)

		for (const publicPage of PUBLIC_PAGES) {
			test(`shows ${publicPage.path}`, async ({ page, baseURL }) => {
				const problems = await watchPublicPage(page, baseURL, publicPage)

				const response = await page.goto(publicPage.path)
				expect(response.status()).toBe(publicPage.status ?? 200)
				await expect(page).toHaveTitle(publicPage.title)
				await expect(publicPage.visible(page)).toBeVisible()

				await scrollThrough(page)
				await expectImagesLoaded(page)
				if (publicPage.path === '/') {
					// loaded after the page: the plans of the database (prisma/seed.js),
					// and the animation
					const starter = page.getByRole('heading', { exact: true, name: 'Starter' })
					await expect(page.getByTestId('plan-month').filter({ has: starter })).toContainText('3,90€')
					await expect(page.getByTestId('rive-component')).toBeVisible()
				}
				// an exception after the last image still counts
				await page.waitForTimeout(500)
				expect(problems).toEqual([])
			})
		}
	})
}

// A page that no test opens would make the green CI a lie: adding one means
// adding it to PUBLIC_PAGES above or to DASHBOARD_PAGES.
test('opens every page of the build, here or in the e2e suites', () => {
	const manifest = JSON.parse(readFileSync(path.join(__dirname, '../../.next/app-path-routes-manifest.json'), 'utf8'))
	const built = Object.entries(manifest)
		// the other entries are the API routes and the metadata files
		.filter(([file]) => file.endsWith('/page'))
		.map(([, route]) => route)
		// shown only when the root layout itself throws
		.filter(route => route !== '/_global-error')
	const opened = [
		...PUBLIC_PAGES.map(publicPage => publicPage.route ?? publicPage.path),
		...DASHBOARD_PAGES.map(dashboardPage => dashboardPage.path),
		BILLING_PAGE,
	]
	expect(built.sort()).toEqual(opened.sort())
})

test('refuses an empty contact form in the browser, without sending it', async ({ page, baseURL }) => {
	const problems = await watchPublicPage(page, baseURL, { path: '/contact' })
	const posts = []
	page.on('request', request => {
		if (request.method() === 'POST') posts.push(request.url())
	})

	await page.goto('/contact')
	const send = page.getByRole('button', { name: 'Send message', exact: true })
	// before React takes over, the browser would send the form by itself
	await expect
		.poll(() => send.evaluate(button => Object.keys(button).some(key => key.startsWith('__react'))))
		.toBe(true)
	await send.click()

	const messages = ['First name is required', 'Last name is required', 'Email is required', 'Message is required']
	await Promise.all(messages.map(message => expect(page.getByText(message, { exact: true })).toBeVisible()))

	await page.locator('#email').fill('not-an-address')
	await expect(page.getByText('Invalid email', { exact: true })).toBeVisible()

	expect(posts).toEqual([])
	expect(problems).toEqual([])
})
