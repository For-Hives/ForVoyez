import config from './vitest.config.mjs'

// real Prisma client here, not the stand-in of the unit tests
const { '@prisma/orm-postgres/orm-client': _, ...alias } = config.resolve.alias

export default {
	...config,
	resolve: { ...config.resolve, alias },
	test: {
		...config.test,
		include: ['tests/integration/**/*.test.js'],
		// the files share one database
		fileParallelism: false,
		environment: 'node',
	},
}
