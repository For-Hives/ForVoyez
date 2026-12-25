import { beforeEach } from 'vitest'
import { mockDeep, mockReset } from 'vitest-mock-extended'
import { ormOver } from './orm.mock'

beforeEach(() => {
	mockReset(prisma)
})

// What the app queries, one mock per operation: `prisma.user.findUnique`...
const prisma = mockDeep()

// What the app imports from '@/services/prisma.service', on top of these mocks
const db = ormOver(prisma)

export { db, prisma }
