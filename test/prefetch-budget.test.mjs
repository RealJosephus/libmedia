import assert from 'node:assert/strict'
import test from 'node:test'
import PrefetchBudget from '../packages/avpipeline/src/PrefetchBudget.ts'

test('allows decoder demand under pressure and resumes prefetch after real frees', () => {
  const maximum = 512 * 1024 * 1024
  const budget = new PrefetchBudget(maximum)
  let used = maximum * 0.85, packets = 0, samples = 0
  const check = (time, demand = false) => budget.shouldWait(time, demand, () => { samples++; return used }, () => packets)
  assert.equal(check(0), true)
  assert.equal(check(1, true), false)
  assert.equal(check(2), true)
  assert.equal(samples, 1)
  used = undefined
  assert.equal(check(100), true)
  used = maximum * 0.7
  assert.equal(check(200), true)
  used = maximum * 0.6
  packets = maximum / 16
  assert.equal(check(300), true)
  packets *= 0.75
  assert.equal(check(400), true)
  packets = 0
  assert.equal(check(500), false)
  used = maximum * 0.7
  assert.equal(check(600), false)
})

test('caps the per-task packet cache on a large heap independently of the allocator probe', () => {
  const budget = new PrefetchBudget(2 * 1024 ** 3)
  const check = (time, mb) => budget.shouldWait(time, false, () => undefined, () => mb * 1024 ** 2)
  assert.equal(check(0, 60), false)
  assert.equal(check(100, 64), true)
  assert.equal(check(200, 60), true)
  assert.equal(check(300, 31), false)
})
