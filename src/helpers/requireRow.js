/**
 * Prisma 8 answers null when `updateFirst` or `deleteFirst` finds no row, where
 * Prisma 7 threw. A write that must have changed its row goes through this.
 * @param {T | null} row
 * @param {string} model
 * @returns {T}
 * @template T
 */
export function requireRow(row, model) {
	if (!row) {
		throw new Error(`No ${model} found to change`)
	}
	return row
}
