import assert from 'node:assert/strict'
import test from 'node:test'
import { avcCodecString } from '../packages/avutil/src/function/avcCodecString.ts'

test('advertises the profile, constraints and level of the AVC configuration record', () => {
  assert.equal(avcCodecString('avc1', 100, 31, Uint8Array.of(1, 110, 0x10, 41)), 'avc1.6e1029')
  assert.equal(avcCodecString('avc1', 110, 40), 'avc1.6e0028')
  assert.equal(avcCodecString('avc1', 77, 31, Uint8Array.of(1, 100)), 'avc1.4d001f')
  assert.equal(avcCodecString('avc1', 0, 0, Uint8Array.of(1, 66, 0xe0, 30)), 'avc1.42e01e')
})
