// The dashboard pages opened by dashboard-screenshots.js, for each test account.
// tests/smoke/pages.spec.js reads this list too: a page of the build that is
// neither here nor in its own list fails the CI.

// Each page with what shows it is rendered (role and label selectors, with
// generous timeouts: the data comes from server actions after the load).
const DASHBOARD_PAGES = [
	{
		ready: page =>
			page.getByRole('heading', {
				name: 'Your ForVoyez account',
				level: 1,
			}),
		name: 'dashboard',
		path: '/app',
	},
	{
		ready: page => page.getByRole('button', { name: 'Add token' }),
		path: '/app/tokens',
		name: 'tokens',
	},
	{
		ready: page => page.getByRole('button', { name: 'Analyze your image' }),
		path: '/app/playground',
		name: 'playground',
	},
	{
		ready: page => page.getByTestId('usage-chart-container').or(page.getByTestId('no-usage-data')).first(),
		path: '/app/usage',
		name: 'usage',
	},
	{
		ready: page => page.locator('[data-testid^="plan-"]').first(),
		path: '/app/plans',
		name: 'plans',
	},
]

// Apart: it sends the visitor elsewhere.
const BILLING_PAGE = '/app/billing'

module.exports = { BILLING_PAGE, DASHBOARD_PAGES }
