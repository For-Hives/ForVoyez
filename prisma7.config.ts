import { defineConfig } from '@prisma/prisma7/config'

// The Prisma 7 CLI (`prisma7`) keeps the migrations of prisma/migrations. The
// queries of the app run on Prisma 8, see prisma.config.ts.
//
// Prisma 7 no longer loads `.env` on its own. Keep the Prisma 6 behaviour
// (read `./.env` when it exists) without depending on `dotenv`, which is not
// installed in production images. Variables already set in the environment
// (CI, Docker, Coolify) always win.
try {
	process.loadEnvFile()
} catch {
	// no .env file: rely on the real environment
}

export default defineConfig({
	migrations: {
		seed: 'node prisma/seed.js',
		path: 'prisma/migrations',
	},
	datasource: {
		// read directly instead of using env(), which throws when unset: some
		// commands (`prisma7 validate`) need no database
		url: process.env.DATABASE_URL,
	},
	schema: 'prisma/schema.prisma',
})
