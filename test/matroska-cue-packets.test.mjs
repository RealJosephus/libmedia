import assert from 'node:assert/strict'
import test from 'node:test'
import { CuePackets } from '../packages/avformat/src/formats/matroska/cuePackets.ts'

test('Matroska cue packets match the stream, timestamp, Cluster and optional outer or inner Block position', () => {
  const cache = new CuePackets()
  const key = { stream: 2, seconds: 1.25, cluster: 100n, payload: 107n, block: 111n, data: Uint8Array.of(17) }
  cache.remember(key, 0x81, false)
  key.data[0] = 0
  cache.remember({ ...key, group: 137n, block: 144n, data: Uint8Array.of(24) }, 0, false)
  cache.remember({ ...key, cluster: 500n, payload: 507n, block: 511n, data: Uint8Array.of(32) }, 0x80, false)
  assert.deepEqual(cache.find(2, 1.25, 100n), Uint8Array.of(17))
  assert.deepEqual(cache.find(2, 1.25, 500n, 4), Uint8Array.of(32))
  for (const relative of [30, 37]) {
    const data = cache.find(2, 1.25, 100n, relative)
    assert.deepEqual(data, Uint8Array.of(24))
    data[0] = 0
  }
  for (const relative of [-1, 0, 3, 5, 29, 33, 38, NaN, 4.5]) {
    assert.equal(cache.find(2, 1.25, 100n, relative), undefined)
  }
  assert.equal(cache.find(1, 1.25, 100n), undefined)
  assert.equal(cache.find(2, 1.24, 100n), undefined)
  assert.equal(cache.find(2, 1.25, 101n), undefined)
})

test('invisible, reserved, codec-dependent and oversized packets never evict visible thumbnails', () => {
  const cache = new CuePackets()
  const key = { stream: 0, seconds: 0, cluster: 10n, payload: 16n, block: 20n, data: Uint8Array.of(1) }
  cache.remember(key, 0x80, false)
  for (let i = 0; i < 17; i++) {
    const frame = { ...key, block: BigInt(100 + i), data: Uint8Array.of(7) }
    for (const flags of [0, 0x88, 0x90, 0xa0, 0xc0]) cache.remember(frame, flags, false)
    for (const flags of [8, 0x80]) cache.remember({ ...frame, group: 99n }, flags, false)
    cache.remember({ ...frame, group: 99n }, 0, true)
    cache.remember({ ...frame, data: new Uint8Array(512 * 1024 + 1) }, 0x80, false)
    assert.equal(cache.find(0, 0, 10n, 84 + i), undefined)
  }
  assert.deepEqual(cache.find(0, 0, 10n), Uint8Array.of(1))
  for (let i = 0; i < 16; i++) cache.remember({ ...key, block: BigInt(100 + i), data: Uint8Array.of(i) }, 0x80, false)
  assert.equal(cache.find(0, 0, 10n, 4), undefined)
  assert.deepEqual(cache.find(0, 0, 10n, 84), Uint8Array.of(0))
})
