const { execFileSync, spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const cwd = join(__dirname, '..', 'bangdream-optimize-portTsugu')
const patch = readFileSync(join(__dirname, '..', 'team-server', 'medley-seed.patch'))
const path = 'crates/core/src/medley/seed.rs'

// A prepared checkout needs no changes, including on repeated server starts.
if (spawnSync('git', ['apply', '--reverse', '--check', '--quiet', '-'], { cwd, input: patch }).status === 0) {
    process.exit(0)
}

// Only replace known versions of the seed patch against the pinned base.
// Apply both diffs in one transaction so an upgrade failure leaves the
// checkout untouched. Other local edits get Git's normal conflict checks.
const legacy = [
    'ee30763996677f2bf7a301f9c4349f60fc53b14a', // round-robin fallback
    '668ac8fa7a96fc37e96f410fad8ae953d37dac62', // second greedy pass
]
const base = '7759880b1567fc8538740e1691dc805dc529479e'
const reverse = execFileSync('git', [
    'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--full-index', '-R', '--', path,
], { cwd })
const upgrade = legacy.some(hash => reverse.includes(`\nindex ${hash}..${base} `))
execFileSync('git', ['apply', '-'], {
    cwd, input: upgrade ? Buffer.concat([reverse, patch]) : patch,
    stdio: ['pipe', 'inherit', 'inherit'],
})
