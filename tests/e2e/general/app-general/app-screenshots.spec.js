const { describeDashboardScreenshots } = require('../../dashboard-screenshots')

// the basic account (no plan, no credit)
describeDashboardScreenshots('basic')
describeDashboardScreenshots('basic', { mobile: true })
