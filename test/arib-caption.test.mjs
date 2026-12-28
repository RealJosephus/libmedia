import assert from 'node:assert/strict'
import test from 'node:test'
import { aribCaptionProfile, AribCaptionAssembler } from '../packages/avformat/src/formats/mpegts/function/arib.ts'
import SubtitlePacketHistory from '../packages/avpipeline/src/SubtitlePacketHistory.ts'
import { group, management, statement } from './arib-fixtures.mjs'

const pes = (...data) => Buffer.concat([Buffer.from([0x80, 0xff, 0xf2, 0xff, 0xff]), ...data])
const timing = { pts: 100n, dts: 50n, pos: 1000n }

test('a private stream needs both matching ARIB component descriptors', () => {
  const descriptor = (tag, ...bytes) => ({ tag, buffer: Uint8Array.from(bytes) })
  const a = descriptor(0xfd, 0, 8), c = descriptor(0xfd, 0, 0x12)
  const tag = n => descriptor(0x52, n)
  for (const n of [0x30, 0x37]) assert.equal(aribCaptionProfile(6, [tag(n), a]), 0)
  assert.equal(aribCaptionProfile(6, [c, tag(0x87)]), 1)
  for (const list of [[a], [c], [a, tag(0x87)], [c, tag(0x30)], [tag(0x38), a], [descriptor(0xfd, 8), tag(0x30)]]) {
    assert.equal(aribCaptionProfile(6, list), undefined)
  }
  assert.equal(aribCaptionProfile(0x1b, [a, tag(0x30)]), undefined)
})

test('languages include display conditions, nonconsecutive tags and linked management units', () => {
  const assembler = new AribCaptionAssembler()
  const first = group(0x81, management.subarray(5, 9), 0, 1)
  const last = group(0x81, management.subarray(9, -2), 1, 1)
  assert.deepEqual(assembler.read(pes(first, statement(3, 'Olá')), timing).map(part => part.tag), [3])
  const result = assembler.read(pes(last, statement(0, '字')), { pts: 700n, pos: 1400n, dts: 600n })
  assert.equal(result.length, 2)
  assert.deepEqual(result[0], { ...timing, tag: -1, data: Uint8Array.from([...first, ...last]),
    languages: [{ tag: 0, language: 'jpn' }, { tag: 3, language: 'por' }] })
  assert.equal(result[1].tag, 0)
  assert.equal(result[1].pts, 700n)
})

test('invalid checksums, broken links, duplicate tags and superimposed data cannot change caption state', () => {
  const assembler = new AribCaptionAssembler()
  const corrupt = Buffer.from(management)
  corrupt[6] ^= 0x40
  const duplicate = Buffer.from(management.subarray(5, -2))
  duplicate[7] = 0x1c
  const first = group(4, [1], 0, 2), last = group(4, [2], 2, 2)
  for (const data of [pes(corrupt), pes(group(0, duplicate)), pes(first, last), pes(management.subarray(0, -2)),
    Buffer.concat([Buffer.from([0x81, 0xff, 0xf0]), management])]) assert.deepEqual(assembler.read(data, timing), [])
  assert.deepEqual(assembler.read(pes(first), timing), [])
  assembler.clear()
  assert.deepEqual(assembler.read(pes(group(4, [3], 1, 2), last), timing), [])
  assert.deepEqual(assembler.read(pes(corrupt, management), timing).map(part => part.tag), [-1])
})

test('repeating management does not discard the active screen from channel history', () => {
  const history = new SubtitlePacketHistory()
  const add = (data, streamIndex, time) => history.append({ data, streamIndex, sideData: [] }, time, 0n)
  add(management, 2, 0n)
  add(statement(0, '字'), 2, 1n)
  add(statement(3, 'Olá'), 3, 2n)
  add(management, 2, 3n)
  assert.deepEqual(history.replay(2, 4n, 'arib').map(p => p.data), [management, statement(0, '字'), management])
})
