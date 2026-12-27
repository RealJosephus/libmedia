import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspect, summary, verifyReview } from '../scripts/check-upstream.mjs'

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'libmedia-review-'))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'master')
  git('config', 'user.name', 'Local fixture')
  git('config', 'user.email', 'fixture@example.com')
  git('config', 'commit.gpgsign', 'false')
  const commit = (name, files) => {
    for (const [file, contents] of Object.entries(files)) {
      if (contents === null) rmSync(join(cwd, file))
      else writeFileSync(join(cwd, file), contents)
    }
    git('add', '--all')
    git('commit', '-qm', name)
    return git('rev-parse', 'HEAD')
  }
  const previous = commit('start', { 'player.ts': 'original', 'remove.ts': 'remove' })
  const reviewed = commit('last review', { 'format.ts': 'baseline' })
  const review = { previous, reviewed, decisions: [{ outcome: 'adapted', reason: 'tested in fork', commits: [reviewed] }] }
  return { cwd, git, commit, review }
}

test('the checkpoint accounts for every source change exactly once', t => {
  const { cwd, review } = repository(t)
  assert.equal(verifyReview(cwd, review), 1)
  assert.throws(() => verifyReview(cwd, { ...review, decisions: [] }), /Missing/)
  assert.throws(() => verifyReview(cwd, { ...review, decisions: review.decisions.concat(review.decisions) }), /duplicate/)
  assert.throws(() => verifyReview(cwd, { ...review, decisions: [{ ...review.decisions[0], outcome: 'merge' }] }), /Non-merge/)
  assert.throws(() => inspect(cwd, review, review.previous), /diverged/)
  assert.match(summary(inspect(cwd, review, review.reviewed)), /current at/)
})

test('merge commits and the patches they integrate each require a review decision', t => {
  const { cwd, git, review, commit } = repository(t)
  const first = commit('first patch', { 'player.ts': 'changed' })
  const tree = git('rev-parse', 'HEAD^{tree}')
  const second = git('commit-tree', tree, '-p', review.reviewed, '-m', 'independent patch')
  const merge = git('commit-tree', tree, '-p', first, '-p', second, '-m', 'integrate both')
  const pending = inspect(cwd, review, merge)
  assert.equal(pending.commits.length, 3)
  assert.equal(pending.commits.at(-1).id, merge)
  assert.equal(pending.commits.at(-1).merge, true)
  const next = {
    previous: review.reviewed, reviewed: merge,
    decisions: [{ outcome: 'adapted', reason: 'ported', commits: [first, second] }]
  }
  assert.throws(() => verifyReview(cwd, next), /Missing/)
  next.decisions.push({ outcome: 'merge', reason: 'same tree', commits: [merge] })
  assert.equal(verifyReview(cwd, next), 3)
  assert.equal(git('rev-parse', 'HEAD'), first)
})

test('inspect compares tree content across linear ports without executing or checking out upstream', t => {
  const { cwd, git, review, commit } = repository(t)
  mkdirSync(join(cwd, '.github'))
  const update = commit('update <script>alert(1)</script>', {
    'new file.ts': 'added', 'player.ts': 'upstream', 'format.ts': 'common', 'remove.ts': null,
    '.github/policy': 'changed', 'package.json': '{}'
  })
  git('switch', '--detach', '-q', review.reviewed)
  const fork = commit('customize', { 'player.ts': 'fork', 'format.ts': 'common' })
  const marker = join(cwd, 'untracked.txt')
  writeFileSync(marker, 'local')
  const result = inspect(cwd, review, update)
  assert.equal(result.fork, fork)
  assert.equal(result.tip, update)
  assert.equal(result.commits.length, 1)
  const file = path => result.files.find(entry => entry.path === path)
  assert.equal(file('player.ts').state, 'overlap')
  assert.equal(file('format.ts').state, 'present')
  assert.equal(file('new file.ts').state, 'upstream')
  assert.equal(file('remove.ts').status, 'D')
  assert.ok(file('.github/policy').sensitive && file('package.json').sensitive)
  assert.doesNotMatch(summary(result), /<script>/)
  assert.equal(git('rev-parse', 'HEAD'), fork)
  assert.equal(git('status', '--porcelain'), '?? untracked.txt')
})
