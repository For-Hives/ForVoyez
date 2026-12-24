// The Prisma 8 client as the app calls it (`db.orm.public.User.where(...)`),
// on top of a client that takes one options object per call
// (`client.user.findUnique({ where, select })`). The tests set and read their
// mocks on that client: one call per query, with everything the chain asked.
//
// It follows Prisma 8 where the app depends on it: an update or a delete that
// finds no row answers null, and a filter on `undefined` throws. The queries
// themselves run on a real PostgreSQL in tests/integration.

// One-field unique keys: such a filter is a findUnique, any other a findFirst
const UNIQUE_KEYS = {
	Token: ['id', 'jwt', 'jwtHash'],
	User: ['clerkId'],
	Usage: ['id'],
	Plan: ['id', 'variantId'],
	Subscription: ['id', 'lemonSqueezyId'],
	WebhookEvent: ['id'],
}

const ROW_NOT_FOUND = 'P2025'

const comparisons = {
	like: pattern => ({ startsWith: pattern.replace(/%$/, '') }),
	neq: value => ({ not: value }),
	gte: value => ({ gte: value }),
	in: value => ({ in: value }),
	lt: value => ({ lt: value }),
	eq: value => value,
}

// `row => row.credits.gte(1)` answers { credits: { gte: 1 } }, and
// `row => row.id.asc()` answers { id: 'asc' }
const row = new Proxy(
	{},
	{
		get: (_, field) => ({
			...Object.fromEntries(
				Object.entries(comparisons).map(([name, build]) => [name, value => ({ [field]: build(value) })])
			),
			desc: () => ({ [field]: 'desc' }),
			asc: () => ({ [field]: 'asc' }),
			field,
		}),
	}
)

const fns = {
	subtract: (_field, value) => ({ decrement: value }),
	add: (_field, value) => ({ increment: value }),
}

/** Stand-ins for `and` and `or` of '@prisma/orm-postgres/orm-client'. */
export const and = (...conditions) => Object.assign({}, ...conditions)
export const or = (...conditions) => ({ OR: conditions })

function rowsOf(query, model) {
	const { where, ...rest } = query
	return { ...rest, ...(where && { where: checked(where, model) }) }
}

function checked(where, model) {
	for (const [field, value] of Object.entries(where)) {
		if (value === undefined) {
			throw new Error(`Cannot filter ${model} on ${field}: its value is undefined`)
		}
	}
	return where
}

function isUnique(model, where = {}) {
	const fields = Object.keys(where)
	return fields.length === 1 && UNIQUE_KEYS[model].includes(fields[0])
}

const resolve = value => (typeof value === 'function' ? value(row, { fns }) : value)

// A mock without an answer stands for a write that found its row
async function nullWhenMissing(call) {
	try {
		return (await call()) ?? {}
	} catch (error) {
		if (error.code === ROW_NOT_FOUND) return null
		throw error
	}
}

function collection(table, model, query = {}) {
	const next = change => collection(table, model, { ...query, ...change })
	const asked = () => rowsOf(query, model)
	return {
		where: condition => next({ where: { ...query.where, ...resolve(condition) } }),
		select: (...fields) => next({ select: Object.fromEntries(fields.map(field => [field, true])) }),
		include: (relation, refine) =>
			next({ include: { ...query.include, [relation]: refine ? refine(collection(null, relation)).query : true } }),
		orderBy: order => next({ orderBy: resolve(order) }),
		limit: take => next({ take }),
		query,

		all: async () => table().findMany(...(Object.keys(query).length > 0 ? [asked()] : [])),
		first: async () => (await table()[isUnique(model, query.where) ? 'findUnique' : 'findFirst'](asked())) ?? null,
		aggregate: async build => {
			const [name] = Object.keys(build({ count: () => 'count' }))
			return { [name]: await table().count(asked()) }
		},
		create: async data => table().create({ data }),
		createAndCount: async (data, options) =>
			(await table().createMany({ data, skipDuplicates: options?.onConflict === 'skip' })).count,
		upsert: async ({ conflictOn = [UNIQUE_KEYS[model][0]], create, update }) =>
			table().upsert({ where: Object.fromEntries(conflictOn.map(key => [key, create[key]])), create, update }),
		updateFirst: async data => nullWhenMissing(() => table().update({ ...asked(), data: resolve(data) })),
		updateAndCount: async data => (await table().updateMany({ ...asked(), data: resolve(data) })).count,
		deleteFirst: async () => nullWhenMissing(() => table().delete(asked())),
	}
}

const clients = new WeakMap()

/** The Prisma 8 `db` whose queries reach `client`: the same one at each call. */
export function ormOver(client) {
	if (!clients.has(client)) clients.set(client, createOrm(client))
	return clients.get(client)
}

function createOrm(client) {
	return {
		orm: {
			public: Object.fromEntries(
				Object.keys(UNIQUE_KEYS).map(model => [
					model,
					collection(() => client[model[0].toLowerCase() + model.slice(1)], model),
				])
			),
		},
		transaction: (callback, options) => client.$transaction(inner => callback(ormOver(inner)), options),
		raw: {
			sql: (strings, ...values) => {
				const plan = { build: () => ({ strings, values }), returnsRow: () => plan }
				return plan
			},
		},
		query: ({ strings, values }) => client.$executeRaw(strings, ...values),
	}
}
