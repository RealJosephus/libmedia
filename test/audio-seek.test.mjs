import assert from 'node:assert/strict'
import test from 'node:test'
import { samplesBeforeSeek } from '../packages/avpipeline/src/AudioSeek.ts'

test('negative MP2 priming preserves the 14 milliseconds on the audible side of zero', () => {
  const count = 1152
  assert.equal(samplesBeforeSeek(-10n, 1, 1000, 48000, count, 0n), 480)
  assert.equal(samplesBeforeSeek(-10n, 1, 1000, 48000, count, 13n), 1104)
  assert.equal(samplesBeforeSeek(-10n, 1, 1000, 48000, count, 14n), count)
  assert.equal(samplesBeforeSeek(14n, 1, 1000, 48000, count, 14n), 0)
})

test('clip at sample granularity even for fractional milliseconds and large absolute timestamps', () => {
  assert.equal(samplesBeforeSeek(-1n, 1, 44100, 44100, 4096, 0n), 1)
  assert.equal(samplesBeforeSeek(0n, 1, 44100, 44100, 4096, 1n), 45)
  assert.equal(samplesBeforeSeek(89991n, 1, 90000, 48000, 1024, 1000n), 5)
  assert.equal(samplesBeforeSeek(90000n, 1, 90000, 48000, 1024, 995n), 0)
  assert.equal(samplesBeforeSeek(360000000000000000n - 1n, 1, 90000, 48000, 1024, 4000000000000000n), 1)
  assert.equal(samplesBeforeSeek(249n, 4, 1000, 48000, 512, 1000n), 192)
  assert.equal(samplesBeforeSeek(0n, 1, 0, 48000, 512, 0n), 512)
})
