// Renovate merges minor, patch and lock file updates alone, and a merge deploys.
// Both delays are needed: Renovate does not check the age of the packages its
// lock file maintenance brings in, pnpm does the resolving there.
// @vitest-environment node

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const renovate = JSON.parse(readFileSync(resolve(process.cwd(), 'renovate.json'), 'utf8'))
const workspace = readFileSync(resolve(process.cwd(), 'pnpm-workspace.yaml'), 'utf8')

const { dependencies, devDependencies } = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8'))

const ONE_DAY_IN_MINUTES = 24 * 60

// Released together with the same version: excluding next alone would block its fix.
const NEXT_FAMILY = ['next', '@next/*']

// What Renovate writes for a security fix: package@1.2.3, or package@1.2.3 || 1.2.4.
const SECURITY_FIX = /^(@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+[\w.+-]*( \|\| \d+\.\d+\.\d+[\w.+-]*)*$/

function excludedFromPnpmDelay() {
	const block = workspace.match(/^minimumReleaseAgeExclude:\n((?:[ \t]*(?:- .*|#.*)?\n)*)/m)?.[1] ?? ''
	return [...block.matchAll(/^\s*- (["']?)(.*?)\1\s*$/gm)].map(match => match[2])
}

describe('release age of automatic updates', () => {
	it('makes Renovate wait one day after a release', () => {
		expect(renovate.minimumReleaseAge).toBe('1 day')
	})

	it('has no package rule removing the Renovate delay', () => {
		for (const rule of renovate.packageRules) {
			expect(rule).not.toHaveProperty('minimumReleaseAge')
		}
	})

	it('makes pnpm refuse the same releases during lock file maintenance', () => {
		expect(renovate.lockFileMaintenance.automerge).toBe(true)
		expect(Number(workspace.match(/^minimumReleaseAge: (\d+)$/m)?.[1])).toBe(ONE_DAY_IN_MINUTES)
	})

	it('lets only Next and exact security fixes escape the pnpm delay', () => {
		// a single line, in the form read above: nothing can be excluded out of sight
		expect(workspace.match(/minimumReleaseAgeExclude\b/g)).toHaveLength(1)
		const excluded = excludedFromPnpmDelay()
		expect(excluded).toEqual(expect.arrayContaining(NEXT_FAMILY))
		for (const entry of excluded.filter(name => !NEXT_FAMILY.includes(name))) {
			expect(entry).toMatch(SECURITY_FIX)
		}
	})

	it('keeps Next at an exact version, as nothing delays its releases in pnpm', () => {
		const next = Object.entries({ ...dependencies, ...devDependencies }).filter(([name]) =>
			/^(next$|@next\/)/.test(name)
		)
		expect(next.map(([name]) => name)).toContain('next')
		for (const [, version] of next) {
			expect(version).toMatch(/^\d+\.\d+\.\d+(-[\w.]+)?$/)
		}
	})

	it('lets Renovate exclude a security fix from the pnpm delay', () => {
		expect(renovate.vulnerabilityAlerts.minimumReleaseAge).toBeNull()
		expect(renovate.toolSettings.minimumReleaseAgeExcludeSecurityUpdates).toBe(true)
	})
})
