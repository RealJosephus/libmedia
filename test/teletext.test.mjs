import assert from 'node:assert/strict'
import test from 'node:test'
import { teletextPages } from '../packages/avformat/src/formats/mpegts/function/teletext.ts'
import SubtitlePacketHistory from '../packages/avpipeline/src/SubtitlePacketHistory.ts'

const descriptor = (tag, ...data) => ({ tag, buffer: Uint8Array.from(data) })
const english = [101, 110, 103]
test('Teletext page identity includes the magazine and BCD digits, not the language', () => {
  const entries = [
    descriptor(0x56, ...english, 9, 0, ...english, 16, 0x88, ...english, 0x12, 0x34),
    descriptor(0x46, ...english, 0x2a, 0x34, ...english, 0x13, 0x34),
    descriptor(0x56, ...english, 0x2a, 0x34)
  ]
  assert.deepEqual(teletextPages(entries), [
    { language: 'eng', page: 888, selector: 16, bcd: 136, hearingImpaired: false },
    { language: 'eng', page: 234, selector: 42, bcd: 52, hearingImpaired: true },
    { language: 'eng', page: 334, selector: 19, bcd: 52, hearingImpaired: false }
  ])
})

test('incomplete descriptors, invalid digits and index-only services are excluded', () => {
  assert.deepEqual(teletextPages([
    descriptor(0x59, ...english, 16, 0x88),
    descriptor(0x56, ...english, 16, 0x88, 1),
    ...[0, 1, 3, 4, 6, 31].map(type => descriptor(0x56, ...english, type << 3, 0)),
    descriptor(0x46, ...english, 0x12, 0xa0, ...english, 0x12, 0x0f)
  ]), [])
  assert.equal(teletextPages([descriptor(0x46, 0, 0, 0, 0x12, 0x34)])[0].language, 'und')
})

test('a late selection replays service data from before the active row', () => {
  const history = new SubtitlePacketHistory()
  const records = [3, 4, 3, 3].map((streamIndex, i) => ({ streamIndex, sideData: [], data: Uint8Array.of(i) }))
  records.forEach((packet, i) => history.append(packet, BigInt(i * 5000), 0n))
  assert.deepEqual(history.replay(3, 12000n, 'teletext'), [records[0], records[2], records[3]])
})
