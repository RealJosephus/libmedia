import assert from 'node:assert/strict'
import test from 'node:test'
import { hevcCodecString } from '../packages/avutil/src/function/hevcCodecString.ts'
import { selectHevcSampleEntry } from '../packages/avplayer/src/function/selectHevcSampleEntry.ts'

test('formats Main 10, profile space, high tier and all significant constraint bytes', () => {
  const record = Uint8Array.of(1, 2, 0x20, 0, 0, 0, 0xb0, 0, 0, 0, 0, 0, 153)
  assert.equal(hevcCodecString('hvc1', 0, 0, record), 'hvc1.2.4.L153.B0')
  record.set([0xa3, 0x80, 0, 0, 1, 0, 0x19, 0, 2], 1)
  assert.equal(hevcCodecString('hev1', 0, 0, record), 'hev1.B3.80000001.H153.00.19.00.02')
  assert.equal(hevcCodecString('hev1', 1, 120), 'hev1.1.0.L120')
})

test('retains the input parameter-set placement when negotiating an HEVC sample entry', () => {
  const base = 'hev1.2.4.L153.B0'
  const profile8 = { profile: 8, level: 9, compatibleBase: true }
  const accept = prefix => mime => mime.startsWith('video/mp4; codecs="' + prefix)
  assert.deepEqual(selectHevcSampleEntry(base, 'hvc1', profile8, () => true),
    { mime: 'video/mp4; codecs="dvh1.08.09"', entry: 'dvh1' })
  assert.equal(selectHevcSampleEntry(base, 'hvc1', profile8, accept('hvc1.')).entry, 'hvc1')
  assert.equal(selectHevcSampleEntry(base, 'hvc1', profile8, accept('hev1.')).entry, 'hev1')
  assert.equal(selectHevcSampleEntry(base, 'dvhe', profile8, () => true).entry, 'dvhe')
  assert.equal(selectHevcSampleEntry(base, 'hev1', undefined, accept('hvc1.')), undefined)
  const offered = []
  assert.equal(selectHevcSampleEntry(base, 'dvh1', { profile: 5, level: 9, compatibleBase: false },
    mime => { offered.push(mime); return accept('hvc1.')(mime) }), undefined)
  assert.deepEqual(offered, ['video/mp4; codecs="dvh1.05.09"', 'video/mp4; codecs="dvhe.05.09"'])
})
