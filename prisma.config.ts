import { defineConfig, postgres16, postgresDriver, prisma7Schema } from '@prisma/orm-postgres/config'
import { definePrismaConfig } from 'prisma/config'

// Prisma 8: only `prisma contract emit`, which reads prisma/schema.prisma and
// writes src/prisma/contract.json and contract.d.ts for the client of
// src/services/prisma.service.js. The migrations stay with the Prisma 7 CLI
// (`prisma7`, see prisma7.config.ts): do not run `prisma db migrate`,
// `db update` or `db sign`, they would write their own history in the database.
export default definePrismaConfig({
	orm: defineConfig({
		contract: prisma7Schema('prisma/schema.prisma', {
			requiredCapabilities: [...postgres16, ...postgresDriver],
		}),
		output: 'src/prisma',
	}),
})
