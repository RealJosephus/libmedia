import assert from 'node:assert/strict'
import test from 'node:test'
import { blockLayout } from '../packages/avformat/src/formats/matroska/blockLayout.ts'

const block = (flags, ...bytes) => blockLayout(Uint8Array.of(0x81, 0xff, 0xfd, flags, ...bytes), false)

test('Matroska payload coordinates preserve the signed clock and full decoder track number', () => {
  assert.deepEqual(block(0x88, 9), { track: 1, timestamp: -3, flags: 0x88, offset: 4, sizes: [1] })
  const maximum = Uint8Array.of(8, 255, 255, 255, 255, 1, 0, 0x08, 12, 13)
  assert.deepEqual(blockLayout(maximum, true),
    { track: 0xffffffff, timestamp: 256, flags: 8, offset: 8, sizes: [2] })
  maximum[0] = 9
  assert.equal(blockLayout(maximum, true), undefined)
  for (const track of [0, 1, 0x80]) {
    assert.equal(blockLayout(Uint8Array.of(track, 0, 0, 0, 12), false), undefined)
  }
  assert.equal(blockLayout(Uint8Array.of(0x81, 0, 0, 0x80, 12), true), undefined)
  assert.equal(block(0x10, 12), undefined)
  assert.equal(block(0x80), undefined)
})

test('Matroska lace headers delimit all frames before demux, including eight-byte signed deltas', () => {
  const fixed = block(4, 2, 1, 2, 3, 4, 5, 6)
  assert.deepEqual(fixed.sizes, [2, 2, 2])
  assert.equal(fixed.offset, 5)
  const xiph = block(2, 2, 255, 0, 2, ...new Uint8Array(258))
  assert.deepEqual(xiph.sizes, [255, 2, 1])
  assert.equal(xiph.offset, 8)
  const ebml = block(6, 3, 0x82, 1, 0x80, 0, 0, 0, 0, 0, 0, 0xbe, ...new Uint8Array(11))
  assert.deepEqual(ebml.sizes, [2, 3, 2, 4])
  assert.equal(ebml.offset, 15)
  for (const data of [[2, 0, 8], [2, 1, 0, 8, 9], [2, 1, 255, 255], [2, 1, 2, 8, 9],
    [4, 1, 1, 2, 3], [4, 2, 1, 2], [6, 1, 0, 1, 2], [6, 1, 1, 0, 0, 0], [6, 2, 0x81, 0xbe, 1, 2, 3]]) {
    assert.equal(block(...data), undefined)
  }
})
