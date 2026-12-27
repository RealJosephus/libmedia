import assert from 'node:assert/strict'
import test from 'node:test'
import { sampleIndex } from '../packages/avformat/src/formats/avi/indexPosition.ts'
import { xsubTimes, xsubWindow } from '../packages/avformat/src/formats/avi/xsub.ts'

test('AVI selects the last sample at or before a tick and rewinds only video to a key', () => {
  const samples = [11n, 12n, 12n, 14n, 17n, 20n].map((dts, i) => ({ dts, key: i % 3 === 0 }))
  assert.equal(sampleIndex([], 0n, 1, true), -1)
  assert.equal(sampleIndex(samples, 0n, 0, true), 0)
  assert.equal(sampleIndex(samples, 12n, 0, false), 2)
  assert.equal(sampleIndex(samples, 13n, 0, true), 0)
  assert.equal(sampleIndex(samples, 14n, 0, true), 3)
  assert.equal(sampleIndex(samples, 17n, 0, false), 4)
  assert.equal(sampleIndex(samples, 43n, 0, true), 3)
  assert.equal(sampleIndex(samples, 43n, 0, false), 5)
})

test('fixed-size AVI audio seeks use byte offsets without losing integer precision', () => {
  const origin = 2n ** 54n
  const samples = [0n, 2n, 5n].map(tick => ({ dts: (origin + tick) * 6n, key: true }))
  assert.equal(sampleIndex(samples, origin + 1n, 6, false), 0)
  assert.equal(sampleIndex(samples, origin + 2n, 6, false), 1)
  assert.equal(sampleIndex(samples, origin + 4n, 6, false), 1)
})

test('both XSUB delays use the requested time even when video rolls back to an earlier key', async () => {
  const video = [
    { pos: 100n, dts: 4000n, key: true },
    { pos: 400n, dts: 8000n, key: true },
    { pos: 700n, dts: 8500n, key: false }
  ]
  const target = 8500n
  const key = video[sampleIndex(video, target, 0, true)]
  assert.equal(key.dts, 8000n)
  const samples = [
    { pos: 160n, cue: '[00:00:04.500-00:00:05.000]' },
    { pos: 200n, cue: '[00:00:06.250-00:00:07.000]' },
    { pos: 300n, cue: '[00:00:08.250-00:00:09.000]' },
    { pos: 500n, cue: '[00:00:09.125-00:00:16.900]' }
  ]
  const timing = async sample => xsubTimes(Buffer.from(sample.cue))
  for (const [delay, expected] of [[0n, 8250n], [2000n, 6250n]]) {
    const time = target - delay
    const { start, end } = await xsubWindow(samples, key.pos, time, timing)
    const held = await timing(samples[start])
    assert.equal(end, 3)
    assert.equal(held.start, expected)
    assert.ok(held.start <= time && time < held.start + held.duration)
  }
})
