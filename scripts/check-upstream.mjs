import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = 'https://github.com/zhaohappy/libmedia'
const trackingRef = 'refs/remotes/upstream/master'
const root = fileURLToPath(new URL('../', import.meta.url))
const oid = /^[0-9a-f]{40}$/

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']
  }).trimEnd()
}

function ancestor(cwd, base, tip) {
  if (!oid.test(base) || !oid.test(tip)) throw Error('A full commit ID is required')
  try {
    git(cwd, 'merge-base', '--is-ancestor', base, tip)
  }
  catch {
    throw Error('Upstream history diverged or is incomplete. Check the remote and fetch full history before reviewing.')
  }
}

function history(cwd, from, to) {
  ancestor(cwd, from, to)
  if (from === to) return []
  return git(cwd, 'log', '--reverse', '--topo-order', '--format=%H%x00%P%x00%s', from + '..' + to)
    .split('\n').map(line => {
      const [id, parents, subject] = line.split('\0')
      return { id, merge: parents.includes(' '), subject }
    })
}

// A checkpoint represents a reviewed range, including merges and explicit
// omissions. Only a maintainer updates it after reviewing the diff.
export function verifyReview(cwd, review) {
  const expected = new Map(history(cwd, review.previous, review.reviewed).map(c => [c.id, c.merge]))
  const total = expected.size
  for (const { outcome, reason, commits } of review.decisions) {
    if (!['adapted', 'applied', 'equivalent', 'deferred', 'merge'].includes(outcome)
      || typeof reason !== 'string' || !reason.trim() || !Array.isArray(commits) || !commits.length) {
      throw Error('Invalid review decision')
    }
    for (const id of commits) {
      if (!expected.has(id)) throw Error('Unknown or duplicate reviewed commit ' + id)
      if (!expected.get(id) && outcome === 'merge') throw Error('Non-merge commit recorded as a merge ' + id)
      expected.delete(id)
    }
  }
  if (expected.size) throw Error('Missing review decisions for ' + [...expected.keys()].join(', '))
  return total
}

// Parse NUL-delimited raw tree entries. Compare both the object ID and file
// mode, including deletions, symlinks, submodules and executable-bit changes.
function changes(cwd, base, tip) {
  const fields = git(cwd, 'diff', '--raw', '--no-abbrev', '--no-renames', '-z', '--no-ext-diff',
    '--ignore-submodules=none', base, tip, '--').split('\0')
  const result = new Map()
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [before, after, , blob, status] = fields[i].slice(1).split(' ')
    result.set(fields[i + 1], { object: after + ':' + blob, status, special: [before, after].some(mode =>
      mode !== '000000' && mode !== '100644') })
  }
  return result
}

function sensitive(path, entry) {
  return entry.special || /^(?:\.|build\/|scripts\/|lib\/|dist\/|packages\/(?:common|cheap)\/)/.test(path)
    || /(?:^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|tsconfig.*\.json|[^/]+\.(?:a|wasm|sh|exe|dll))$/i.test(path)
}

export function inspect(cwd, review, target = trackingRef) {
  const verified = verifyReview(cwd, review)
  const tip = git(cwd, 'rev-parse', '--verify', target + '^{commit}')
  const fork = git(cwd, 'rev-parse', 'HEAD')
  const commits = history(cwd, review.reviewed, tip)
  const files = []
  if (commits.length) {
    const local = changes(cwd, review.reviewed, fork)
    for (const [path, entry] of changes(cwd, review.reviewed, tip)) {
      const current = local.get(path)
      const state = current?.object === entry.object ? 'present' : current ? 'overlap' : 'upstream'
      files.push({ path, state, status: entry.status, sensitive: sensitive(path, entry) })
    }
  }
  return { verified, reviewed: review.reviewed, tip, fork, commits, files }
}

function inline(value) {
  // Treat all upstream names and subjects as plain text in Actions summaries.
  return '<code>' + value.slice(0, 230).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ') + '</code>'
}

export function summary(result) {
  const { verified, reviewed, tip, fork, commits, files } = result
  const lines = ['## libmedia upstream review', '',
    'Verified ' + verified + ' checkpoint entries. Fork ' + inline(fork.slice(0, 12)) + '.', '']
  if (!commits.length) return [...lines, 'Upstream is current at ' + inline(tip) + '.', ''].join('\n')
  lines.push('[' + commits.length + ' new commits](' + repository + '/compare/' + reviewed + '...' + tip + ')',
    'including ' + commits.filter(c => c.merge).length + ' merges. No code was applied.', '')
  for (const [label, select] of [
    ['Build, dependencies, permissions and bundled assets', f => f.sensitive && f.state !== 'present'],
    ['Also changed in this fork', f => f.state === 'overlap' && !f.sensitive],
    ['Changed upstream only', f => f.state === 'upstream' && !f.sensitive],
    ['Already identical', f => f.state === 'present']
  ]) {
    const group = files.filter(select)
    lines.push('### ' + label + ' (' + group.length + ')', '')
    for (const f of group.slice(0, 40)) lines.push('- ' + f.status + ' ' + inline(f.path))
    lines.push('')
  }
  lines.push('### Commits in dependency order', '')
  for (const c of commits.slice(0, 100)) {
    lines.push('- [' + c.id.slice(0, 12) + '](' + repository + '/commit/' + c.id + ') ' + inline(c.subject))
  }
  lines.push('', 'The JSON report lists every path and commit. Review the upstream diff against the fork before updating the checkpoint.', '')
  return lines.join('\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args.some(arg => !['--offline', '--json'].includes(arg))) throw Error('Usage: node scripts/check-upstream.mjs [--offline] [--json]')
  const review = JSON.parse(readFileSync(resolve(root, 'upstream-review.json'), 'utf8'))
  if (!args.includes('--offline')) {
    git(root, 'fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
      repository + '.git', 'refs/heads/master:' + trackingRef)
  }
  const result = inspect(root, review)
  const markdown = summary(result)
  const json = JSON.stringify(result, null, 2) + '\n'
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'pending=' + result.commits.length + '\n')
  if (process.env.RUNNER_TEMP && process.env.GITHUB_ACTIONS) {
    writeFileSync(resolve(process.env.RUNNER_TEMP, 'upstream-review.json'), json)
  }
  if (process.env.GITHUB_ACTIONS && !args.includes('--json')) {
    console.log('Verified %d checkpoint entries. Upstream HEAD %s', result.verified, result.tip)
    if (result.commits.length) {
      console.log('::notice title=Upstream review::%d upstream commits await review. See the run summary.', result.commits.length)
    }
  }
  else process.stdout.write(args.includes('--json') ? json : markdown)
}
