import assert from 'node:assert/strict'
import test from 'node:test'
import { initSectionId, segmentIV, segmentRange, subtitleRenditionIndex } from '../packages/avnetwork/src/ioLoader/hlsSegment.ts'

test('variant switching preserves caption identity and refuses to merge two renditions of one language', () => {
  const full = { name: 'English', language: 'en' }
  const hearing = { name: 'English SDH', language: 'en' }
  const other = { name: 'French', language: 'fr' }
  assert.equal(subtitleRenditionIndex([full, hearing], [hearing, full], 1), 0)
  assert.equal(subtitleRenditionIndex([full, hearing], [full], 1), -1)
  assert.equal(subtitleRenditionIndex([full], [other, hearing], 0), 1)
  assert.equal(subtitleRenditionIndex([full], [other, hearing, { ...hearing }], 0), -1)
})

test('implicit IVs preserve the full playlist media sequence in network byte order', () => {
  for (const [sequence, hex] of [
    ['0', '00000000000000000000000000000000'],
    ['4294967297', '00000000000000000000000100000001'],
    ['9007199254740993', '00000000000000000020000000000001'],
    ['18446744073709551615', '0000000000000000ffffffffffffffff'],
  ]) {
    assert.equal(Buffer.from(segmentIV(undefined, sequence)).toString('hex'), hex)
  }
  assert.throws(() => segmentIV(undefined, '18446744073709551616'), RangeError)
  const explicit = Uint8Array.from({ length: 20 }, (_, i) => i).subarray(2, 18)
  assert.deepEqual(new Uint8Array(segmentIV(explicit, '7')), explicit)
})

test('HLS ranges include exactly the requested bytes, including a single initial byte', () => {
  assert.deepEqual(segmentRange(), { from: 0, to: -1 })
  assert.deepEqual(segmentRange({ offset: 0, length: 1 }), { from: 0, to: 0 })
  assert.deepEqual(segmentRange({ offset: 4096, length: 128 }), { from: 4096, to: 4223 })
  for (const range of [{ offset: -1, length: 1 }, { offset: 0, length: 0 }, { offset: Number.MAX_SAFE_INTEGER, length: 2 }]) {
    assert.throws(() => segmentRange(range), RangeError)
  }
})

test('an initialization section changes on rotation of its range, key, or discontinuity', () => {
  const segment = { discontinuitySequence: 4, map: { uri: 'media.mp4', byterange: { offset: 0, length: 32 } } }
  const first = initSectionId(segment)
  assert.equal(first, initSectionId(structuredClone(segment)))
  for (const next of [
    { ...segment, discontinuitySequence: 5 },
    { ...segment, map: { ...segment.map, byterange: { offset: 10, length: 32 } } },
    { ...segment, map: { ...segment.map, key: { method: 'AES-128', uri: 'key' } } },
  ]) assert.notEqual(initSectionId(next), first)
  assert.equal(initSectionId({}), null)
})
