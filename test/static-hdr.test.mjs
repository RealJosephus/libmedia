import assert from 'node:assert/strict'
import test from 'node:test'
import { readMasteringDisplay, writeMasteringDisplay } from '../packages/avformat/src/formats/isobmff/staticHdr.ts'

test('preserves the mastering display coordinates, white point and absolute luminance', () => {
  const wire = Buffer.from('21349baa199608fc8a4839083d1340420098968000000032', 'hex')
  const display = readMasteringDisplay(wire)
  assert.deepEqual(display, {
    primaries: [[0.708, 0.292], [0.17, 0.797], [0.131, 0.046]],
    whitePoint: [0.3127, 0.329], maxLuminance: 1000, minLuminance: 0.005
  })
  assert.deepEqual(Buffer.from(writeMasteringDisplay(display)), wire)
  assert.throws(() => readMasteringDisplay(wire.subarray(0, 23)), RangeError)
})
