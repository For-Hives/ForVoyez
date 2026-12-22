// What a broken page shows whatever its content: shared by the smoke tests
// (public pages) and the e2e suites (dashboard).
const { expect } = require('@playwright/test')

const MOBILE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }

// Collects, from now on, the uncaught exceptions of the page and the 5xx
// answers of our server. Call it before the page is opened.
function watchPage(page, origin) {
	const problems = []
	page.on('pageerror', error => problems.push(`exception: ${error.message}`))
	page.on('response', response => {
		if (response.status() >= 500 && new URL(response.url()).origin === origin) {
			problems.push(`${response.status()}: ${response.request().method()} ${response.url()}`)
		}
	})
	return problems
}

// Scrolls to the bottom, so that the lazy images and sections load.
async function scrollThrough(page) {
	await page.evaluate(async () => {
		for (let top = 0; top < document.documentElement.scrollHeight; top += window.innerHeight / 2) {
			window.scrollTo({ behavior: 'instant', top })
			// biome-ignore lint/performance/noAwaitInLoops: One step after the other, like a visitor who scrolls.
			await new Promise(resolve => setTimeout(resolve, 100))
		}
	})
}

// Every displayed image of our server is loaded. An image hidden at this width
// never loads (lazy), and one of another site is not ours to test.
async function expectImagesLoaded(page) {
	const brokenImages = () =>
		page.evaluate(() =>
			[...document.images]
				.filter(image => image.checkVisibility() && !(image.complete && image.naturalWidth > 0))
				.map(image => image.currentSrc || image.src || image.outerHTML)
				.filter(source => !/^https?:/.test(source) || new URL(source).origin === window.location.origin)
		)
	await expect.poll(brokenImages, { message: 'images not loaded', timeout: 15_000 }).toEqual([])
}

module.exports = { expectImagesLoaded, scrollThrough, watchPage, MOBILE }
