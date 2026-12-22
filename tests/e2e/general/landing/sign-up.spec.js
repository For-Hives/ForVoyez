const { expect, test } = require('@playwright/test')

const { getNextPublicUrl } = require('../../tests-helpers')

// The smoke tests replace the Clerk script: only here is the real form shown.
test('shows the sign-up form to a visitor without a session', async ({ page }) => {
	await page.goto(`${getNextPublicUrl()}/sign-up`)

	await expect(page.locator('input[name="emailAddress"]')).toBeVisible({ timeout: 15_000 })
})
