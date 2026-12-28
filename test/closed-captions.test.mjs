import assert from 'node:assert/strict'
import test from 'node:test'
import { captionServiceDescriptor } from '../packages/avformat/src/formats/mpegts/function/closedCaptions.ts'
import { CaptionOrder, CaptionReplay, extractClosedCaptions } from '../packages/avpipeline/src/ClosedCaptionPackets.ts'
import ClosedCaptionStore from '../packages/avplayer/src/subtitle/ClosedCaptionStore.ts'
import { dtvcc, escapeRbsp, pair, service, show, t35 } from './closed-caption-fixtures.mjs'

const bytes = (...values) => Uint8Array.from(values.flat())
const cc = [...pair(0x14, 0x20), ...dtvcc(0, service(1, [0, 0, 1]))]
const payload = t35(cc)
const frame = (time, data = cc, source = 7) => ({ time, data: bytes(data), source })
const sei = data => escapeRbsp([5, 3, 0, 0, 1, 4, data.length, ...data, 0x80])
const atom = (tag, data) => [0, 0, 0, data.length + 8, ...Buffer.from(tag), ...data]

test('reads registered SEI in byte streams and length-prefixed pictures, never an unregistered or VCL payload', () => {
  for (const [encoding, header] of [['h264', [6]], ['hevc', [78, 1]], ['hevc', [80, 2]], ['vvc', [0, 185]], ['vvc', [0, 193]]]) {
    const nal = [...header, ...sei(payload)]
    assert.deepEqual(extractClosedCaptions(bytes(0, 0, 1, nal, 0, 0, 1, 1), encoding), bytes(cc))
    for (let length = 1; length <= 4; length++) {
      const prefix = Array(length - 1).fill(0)
      assert.deepEqual(extractClosedCaptions(bytes(prefix, nal.length, nal), encoding, length), bytes(cc))
      assert.equal(extractClosedCaptions(bytes(prefix, nal.length + 1, nal), encoding, length), undefined)
    }
    assert.equal(extractClosedCaptions(bytes(0, 0, 1, header, 5, payload.length, payload, 0x80), encoding), undefined)
    assert.equal(extractClosedCaptions(bytes(0, 0, 1, [1, 1], sei(payload)), encoding), undefined)
    assert.equal(extractClosedCaptions(bytes(0, 0, 1, header, sei(payload.slice(0, -1))), encoding), undefined)
  }
  const direct = [0xb5, 0, 47, 3, payload.length - 8, ...payload.slice(8)]
  assert.deepEqual(extractClosedCaptions(bytes(0, 0, 1, 6, sei(direct)), 'h264'), bytes(cc))
  direct[4]--
  assert.equal(extractClosedCaptions(bytes(0, 0, 1, 6, sei(direct)), 'h264'), undefined)
})

test('reads MPEG-2 GA94, AV1 metadata and side data with strict container boundaries', () => {
  assert.deepEqual(extractClosedCaptions(bytes(0, 0, 1, 0xb2, payload.slice(3)), 'mpeg2'), bytes(cc))
  assert.deepEqual(extractClosedCaptions(bytes(0x12, 0, 0x2e, 0, payload.length + 2, 4, payload, 128), 'av1'), bytes(cc))
  assert.equal(extractClosedCaptions(bytes(0x2a, 255, 255, 4, payload), 'av1'), undefined)
  assert.equal(extractClosedCaptions(bytes(0x2a, payload.length, 4, payload), 'av1'), undefined)
  assert.equal(extractClosedCaptions(bytes(cc, 1), 'cc_data'), undefined)
  assert.deepEqual(extractClosedCaptions(bytes(cc), 'cc_data'), bytes(cc))
  const disabled = payload.slice()
  disabled[8] &= 31
  assert.equal(extractClosedCaptions(bytes(0x28, 4, disabled), 'av1'), undefined)
})

test('QuickTime field samples and CDP check marker, footer, checksum and optional timecode', () => {
  const first = pair(65, 66), second = pair(67, 68, 2)
  assert.deepEqual(extractClosedCaptions(bytes(atom('cdat', first.slice(1)), atom('cdt2', second.slice(1))),
    'quicktime'), bytes(first, second))
  assert.equal(extractClosedCaptions(bytes(atom('cdat', [128])), 'quicktime'), undefined)
  for (const tc of [[], [0x71, 0, 0, 0, 0]]) {
    const cdp = [0x96, 0x69, 0, 0x4f, tc.length ? 0xc3 : 0x43, 0, 86, ...tc, 0x72, 0xe0 | cc.length / 3, ...cc, 0x74, 0, 86]
    cdp[2] = cdp.length + 1
    const wrap = () => bytes(atom('ccdp', [...cdp, -cdp.reduce((a, b) => a + b) & 255]))
    assert.deepEqual(extractClosedCaptions(wrap(), 'quicktime'), bytes(cc))
    const invalid = wrap()
    invalid[invalid.length - 1] ^= 1
    assert.equal(extractClosedCaptions(invalid, 'quicktime'), undefined)
    cdp[cdp.length - 1]--
    assert.equal(extractClosedCaptions(wrap(), 'quicktime'), undefined)
  }
})

test('PMT language, easy-reader flag and width are digital-service properties', () => {
  const descriptor = bytes(0xe3, [...Buffer.from('eng')], 0xc1, 255, 255, [...Buffer.from('spa')], 0xc9, 63, 255,
    [...Buffer.from('und')], 127, 255, 255)
  assert.deepEqual(captionServiceDescriptor(descriptor), [
    { number: 1, language: 'eng', easyReader: true, wide: true },
    { number: 9, language: 'spa', easyReader: false, wide: false }
  ])
  assert.deepEqual(captionServiceDescriptor(descriptor.subarray(0, -1)), [])
})

test('different field, channel, text service, parity and XDS boundaries never alias a CC channel', () => {
  const added = []
  const store = new ClosedCaptionStore(track => added.push(track.service.number))
  store.push(frame(10, [...pair(0x14, 0x2a), ...pair(65, 66), ...pair(0x11, 0x60), ...pair(73, 74),
    ...pair(1, 3, 2), ...pair(71, 72, 2), ...pair(15, 110, 2), 252, 0, 0]))
  assert.deepEqual(added, [])
  store.push(frame(20, [...pair(0x14, 0x29), ...pair(65, 66), ...pair(0x1c, 0x20), ...pair(0x15, 0x25, 2), ...pair(0x1d, 0x20, 2)]))
  assert.deepEqual(added, [1, 2, 3, 4])
  const cc2 = store.tracks.get('7/cea608/2').cursor()(-1)
  assert.deepEqual(cc2.header, bytes(2, 1))
  assert.deepEqual(cc2.packets[0].data, bytes(pair(0x14, 0x29).slice(1), pair(65, 66).slice(1), pair(0x1c, 0x20).slice(1)))
  assert.deepEqual(store.tracks.get('7/cea608/3').cursor()(-1).packets[0].data,
    bytes(pair(0x15, 0x25, 2).slice(1), pair(0x1d, 0x20, 2).slice(1)))
})

test('reorders video, reassembles service blocks across frames, resets on loss and isolates transfer cursors', () => {
  const order = new CaptionOrder()
  const announced = []
  const store = new ClosedCaptionStore(track => announced.push(track.service.number))
  store.declare({ source: 7, format: 'cea708', number: 9, language: 'eng', wide: false })
  const digital = dtvcc(3, service(1, show(49)), service(9, show(57)))
  assert.deepEqual(order.push(frame(120, digital.slice(3)), 60), [])
  assert.deepEqual(order.push(frame(80, digital.slice(0, 3)), 70), [])
  for (const unit of order.push(undefined, 120)) store.push(unit)
  assert.deepEqual(announced, [9, 1])
  const track = store.tracks.get('7/cea708/9')
  const first = track.cursor(), second = track.cursor()
  const initial = first(-1)
  assert.deepEqual(initial.header, bytes(9, 0))
  assert.equal(initial.language, 'eng')
  assert.deepEqual(initial.packets, [{ time: 80, data: bytes(show(57)), duration: 0 }])
  structuredClone(initial.packets[0].data, { transfer: [initial.packets[0].data.buffer] })
  assert.deepEqual(second(-1).packets[0].data, bytes(show(57)))
  assert.equal(first(initial.generation), null)
  store.push(frame(130, dtvcc(0, service(9, [65]))))
  store.push(frame(140, dtvcc(2, service(9, [66]))))
  store.push(frame(150, [255, 0xc2, 0x24, 254, 0x41, 0x42]))
  assert.deepEqual(first(initial.generation).packets.map(packet => [...packet.data]), [[65], [143], [66], [143]])
  store.reset()
  const reset = first(initial.generation)
  assert.notEqual(reset.generation, initial.generation)
  assert.deepEqual(reset.packets, [])
})

test('seek replay covers contiguous time only and discards duplicates up to the exact boundary', () => {
  const replay = new CaptionReplay()
  replay.advance(100)
  replay.append([frame(200), frame(170), frame(310)])
  replay.advance(300)
  assert.equal(replay.covers(99), false)
  assert.equal(replay.covers(275), true)
  assert.equal(replay.covers(310), false)
  assert.deepEqual(replay.restore(280).map(f => f.time), [170, 200])
  assert.deepEqual(replay.append([frame(200), frame(280), frame(281)]).map(f => f.time), [281])
  assert.equal(replay.covers(290), false)
  const store = new ClosedCaptionStore(() => {})
  const history = store.declare({ source: 1, format: 'cea708', number: 2 })
  history.append(0, bytes(65))
  const read = history.cursor(), generation = read(-1).generation
  for (let time = 1; time <= 10000; time++) history.append(time, bytes(66))
  let update = read(generation), count = 0
  assert.notEqual(update.generation, generation)
  assert.equal(update.packets[0].time, 1809)
  while (update) {
    count += update.packets.length
    const next = read(update.generation)
    assert.equal(update.preroll, !!next)
    update = next
  }
  assert.equal(count, 8192)
})
