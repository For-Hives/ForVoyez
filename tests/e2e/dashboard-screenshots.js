// Full-page screenshots of the dashboard pages for one test account, one test
// per page. They are saved to e2e-screenshots/<account>/<page>.png (CI uploads
// the folder as the `e2e-screenshots` artifact) and attached to the report.
// The account comes from the Playwright project (see auth/fixtures.js).
// Each page also fails on an uncaught exception, a 5xx answer of our server or
// a broken image. Not on a console message: the development instance of Clerk
// writes some.
const path = require('node:path')
const fs = require('node:fs')

const { expect, test } = require('./auth/fixtures')
const { BILLING_PAGE, DASHBOARD_PAGES } = require('./dashboard-pages')
const { expectImagesLoaded, MOBILE, scrollThrough, watchPage } = require('../page-checks')

const SCREENSHOTS_DIR = path.resolve(__dirname, '../../e2e-screenshots')

function describeDashboardScreenshots(account, { mobile = false } = {}) {
	const suffix = mobile ? '-mobile' : ''

	test.describe(`Dashboard screenshots (${account} account${mobile ? ', mobile' : ''})`, () => {
		if (mobile) test.use(MOBILE)

		for (const { path: url, ready, name } of DASHBOARD_PAGES) {
			test(`${url}`, async ({ page, baseURL }, testInfo) => {
				test.setTimeout(90_000)
				const problems = watchPage(page, baseURL)

				await page.goto(url)
				await expect(page).toHaveURL(url)
				await expect(ready(page)).toBeVisible({ timeout: 45_000 })
				// let the charts and the transitions settle
				await page.waitForTimeout(1500)

				await saveScreenshot(page, testInfo, account, `${name}${suffix}`)

				await scrollThrough(page)
				await expectImagesLoaded(page)
				expect(problems).toEqual([])
			})
		}

		// The billing page sends the visitor elsewhere: to the plans with a
		// toast without a Lemon Squeezy customer, to the Lemon Squeezy customer
		// portal otherwise. That portal is a third-party page with the account's
		// billing details: the navigation to it is blocked and recorded, and the
		// screenshot shows our page.
		test(BILLING_PAGE, async ({ page, baseURL }, testInfo) => {
			test.setTimeout(90_000)
			const problems = watchPage(page, baseURL)
			let portalHost = null
			await page.route(/lemonsqueezy\.com/, route => {
				portalHost = new URL(route.request().url()).host
				return route.abort()
			})

			// No wait on the billing heading: the redirect can happen before it
			// renders (it made this test flaky for the account without customer).
			await page.goto(BILLING_PAGE)
			await expect
				.poll(() => portalHost !== null || page.url().includes('/app/plans'), {
					timeout: 45_000,
				})
				.toBe(true)
			if (page.url().includes('/app/plans')) {
				await expect(page.locator('[data-testid^="plan-"]').first()).toBeVisible({ timeout: 45_000 })
			}
			await page.waitForTimeout(1500)

			testInfo.annotations.push({
				description: portalHost ? `redirect to ${portalHost} (blocked)` : page.url(),
				type: 'billing',
			})
			await saveScreenshot(page, testInfo, account, `billing${suffix}`)
			await expectImagesLoaded(page)
			expect(problems).toEqual([])
		})
	})
}

async function saveScreenshot(page, testInfo, account, name) {
	const file = path.join(SCREENSHOTS_DIR, account, `${name}.png`)
	fs.mkdirSync(path.dirname(file), { recursive: true })
	await page.screenshot({ animations: 'disabled', fullPage: true, path: file })
	await testInfo.attach(`${account}-${name}`, {
		contentType: 'image/png',
		path: file,
	})
}

module.exports = { describeDashboardScreenshots, SCREENSHOTS_DIR }
