import assert from 'node:assert/strict'
import test from 'node:test'
import { parseHeader } from '../packages/avutil/src/codecs/mlp.ts'

function majorSync(type) {
  const data = Buffer.alloc(28)
  data.writeUInt32BE(0xf8726f00 + type)
  data.writeUInt16BE(0xb752, 8)
  data.writeUInt16BE(0x8000 | 1000, 14)
  data[16] = 0x32
  data[17] = 0x44
  return data
}

test('TrueHD exposes the full second presentation in a PES access unit and a bare major sync', () => {
  const data = majorSync(0xba)
  data[4] = 0x10
  data.writeUIntBE((2 << 22) | (1 << 20) | (1 << 15) | (3 << 13) | 0x4f, 5, 3)
  const header = parseHeader(data)
  assert.deepEqual(parseHeader(Buffer.concat([Buffer.of(0x60, 16, 0, 0), data])), header)
  assert.equal(header.syncWord, 0xf8726fba)
  assert.equal(header.sampleRate, 96000)
  assert.equal(header.peakBitrate, 6000000)
  assert.equal(header.accessUnitSize, 80)
  assert.equal(header.channelsThdStream1, 2)
  assert.equal(header.channelLayoutThdStream1, 3)
  assert.equal(header.channelsThdStream2, 8)
  assert.equal(header.channelLayoutThdStream2, 0x63f)
  assert.equal(header.channels, 8)
  assert.deepEqual([header.channelModifierThdStream0, header.channelModifierThdStream1, header.channelModifierThdStream2], [2, 1, 3])
  assert.deepEqual([header.numSubStreams, header.extendedSubstreamInfo, header.substreamInfo], [3, 2, 0x44])
})

test('TrueHD uses the first presentation if necessary and preserves masks above bit 31', () => {
  const data = majorSync(0xba)
  data.writeUIntBE(15 << 15, 5, 3)
  const first = parseHeader(data)
  assert.equal(first.channels, 6)
  assert.equal(first.channelLayoutThdStream1, 0x60f)
  assert.equal(first.channelLayoutThdStream2, 0)
  data.writeUIntBE(0x1601, 5, 3)
  const second = parseHeader(data)
  assert.equal(second.channels, 7)
  assert.equal(second.channelLayoutThdStream2, 0xf80000003)
})

test('MLP reads separate quantization and sampling fields and the LFE speaker bit', () => {
  const data = majorSync(0xbb)
  data[4] = 0x21
  data[5] = 0x98
  data[7] = 4
  const header = parseHeader(data)
  assert.equal(header.sampleRate, 88200)
  assert.equal(header.group2SampleRate, 44100)
  assert.deepEqual([header.group1Bits, header.group2Bits], [24, 20])
  assert.equal(header.channels, 3)
  assert.equal(header.channelLayoutMlp, 0xb)
})

test('incomplete major sync extensions and invalid formats leave the next packet eligible for probing', () => {
  const data = majorSync(0xba)
  data.writeUIntBE(1 << 15, 5, 3)
  for (let n = 0; n < data.length; n++) assert.equal(parseHeader(data.subarray(0, n)), -1)
  data[25] = 1
  data[26] = 0x10
  assert.equal(parseHeader(Buffer.concat([data, Buffer.alloc(3)])), -1)
  assert.equal(parseHeader(Buffer.concat([data, Buffer.alloc(4)])).channels, 2)
  const bad = majorSync(0xbb)
  bad[5] = 0xf0
  assert.equal(parseHeader(bad), -2)
  bad[5] = 0
  bad[7] = 31
  assert.equal(parseHeader(bad), -2)
  bad[3] = 0xbc
  assert.equal(parseHeader(bad), -1)
})
