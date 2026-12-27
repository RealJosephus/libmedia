import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { display, end, object, palette, pcs, raster, red, segment, sup, track, white, windowAt } from './pgs-fixtures.mjs'
import PGSDisplaySets from '../packages/avcodec/src/subtitle/decoder/pgs/pgs.ts'
import { decode } from '../packages/avcodec/src/subtitle/util/rle.ts'
import { readSupDisplay, SupIndex } from '../packages/avformat/src/formats/pgssup/display.ts'
import { contentEncodings, decodeContentData, mediaBlockLimit, subtitleBlockLimit }
  from '../packages/avformat/src/formats/matroska/subtitleCompression.ts'
import History from '../packages/avpipeline/src/SubtitlePacketHistory.ts'

const clock = pts => ({ pts: BigInt(pts), duration: 0n, timeBase: { num: 1, den: 1000 } })
const pixels = ({ data, palette, width, height }) => decode(data, palette, width, height)

function source(bytes) {
  let pos = 0
  return {
    getPos: () => BigInt(pos),
    seek: async to => { pos = Number(to) },
    skip: async length => { pos += length },
    readBuffer: async length => {
      assert.ok(pos + length <= bytes.length, 'read past the end of the SUP stream')
      pos += length
      return bytes.subarray(pos - length, pos)
    }
  }
}

test('split PES, ODS fragments and sparse palette updates remain local to each PGS track', () => {
  const a = new PGSDisplaySets(), b = new PGSDisplaySets()
  const out = [], emit = d => out.push(d)
  const frame = Buffer.concat([pcs({ crop: [0, 1, 0, 0, 0, 3, 0, 2], forced: true }), windowAt(9), palette(),
    object(raster.slice(0, 5), 0x80, raster.length), object(raster.slice(5), 0x40), end])
  for (let n = 0; n < frame.length; n++) a.push(frame.subarray(n, n + 1), clock(n + 50), emit)
  assert.equal(out[0].pts, 50n)
  const rect = out[0].rects[0]
  assert.deepEqual([rect.x, rect.y, rect.cropX, rect.cropWidth, rect.cropHeight, rect.forced], [9, 16, 2, 2, 2, true])
  const update = Buffer.concat([pcs({ state: 0, update: true }), segment(0x14, [0, 1, 1, 81, 240, 90, 90]), end])
  a.push(update, clock(600), emit)
  assert.deepEqual([...pixels(rect).slice(0, 4)], [255, 255, 255, 255])
  assert.deepEqual([...pixels(out[1].rects[0]).slice(0, 4)], [254, 0, 0, 90])
  b.push(update, clock(600), emit)
  assert.deepEqual(out[2].rects, [])
  a.push(Buffer.concat([pcs({ state: 0, clear: true }), end]), clock(1000), emit)
  assert.deepEqual(out[3].rects, [])
  a.push(Buffer.concat([pcs({ state: 0x40 }), end]), clock(1500), emit)
  assert.equal(out.length, 4)
  a.push(Buffer.concat(display(30, red, 0x40)), clock(2000), emit)
  assert.equal(out[4].rects[0].x, 30)
})

test('RLE rejects truncated or crossing runs, supports both run sizes and retains palette alpha', () => {
  const colors = new Uint32Array(256)
  colors[7] = 0x12345678
  const bitmap = decode(Uint8Array.from([0, 0xc1, 4, 7, 0, 0, 0, 0x40, 255, 0, 0x85, 7, 0, 0]), colors, 260, 2)
  assert.deepEqual([...new Uint32Array(bitmap.buffer)].filter(item => item === colors[7]).length, 265)
  for (const bad of [[0], [0, 0x40], [0, 0x81], [0, 0xc0, 9], [0, 0, 1], [1, 1, 1], [1, 0, 0], [0, 0x80, 2]]) {
    assert.equal(decode(Uint8Array.from(bad), colors, 2, 1), undefined)
  }
  assert.equal(decode(new Uint8Array(), colors, 65535, 65535), undefined)
})

test('bad display sets and oversized canvases do not terminate the decoder or corrupt the next HD palette', () => {
  const parser = new PGSDisplaySets(), out = []
  const send = (...segments) => parser.push(Buffer.concat(segments), clock(0), item => out.push(item))
  send(end, pcs({ width: 65535, height: 65535 }), palette(), object(), end)
  send(pcs(), palette(), object([1], 0x80, 8), end)
  send(pcs(), segment(0x14, [0, 0, 1]), object(), end)
  send(pcs(), palette(), object(raster, 0xc0, 8), end)
  send(Buffer.from([0x16, 0xff, 0xff, 0]))
  send(pcs({ width: 1920, height: 1080 }), palette([63, 240, 102, 127]), object(), end)
  assert.equal(out.length, 1)
  const pixel = pixels(out[0].rects[0])
  assert.ok(pixel[0] > 253 && pixel[1] < 2 && pixel[2] < 2 && pixel[3] === 127)
})

test('SUP groups all PG segments, wraps the PCS clock exactly and uses a missing DTS only as a PTS fallback', async () => {
  const first = sup(0xfffffff0, display())
  const second = sup(0x20, display(8, white, 0x40), 0xfffffff8)
  const io = source(Buffer.concat([first, second]))
  const a = await readSupDisplay(io)
  const b = await readSupDisplay(io, a.pts)
  assert.equal(a.pts, 0xfffffff0n)
  assert.equal(a.dts, a.pts)
  assert.ok(a.key && b.key && b.pos % 2n === 1n)
  assert.equal(b.pts, 0x100000020n)
  assert.equal(b.dts, 0xfffffff8n)
  assert.deepEqual(Buffer.from(a.data), Buffer.concat(display()))
  const corrupt = first.slice()
  corrupt[32] = 0
  assert.equal(await readSupDisplay(source(corrupt)), undefined)
  const large = sup(0, [pcs(), ...Array(65).fill(segment(0x15, new Uint8Array(0xffff))), end])
  assert.equal(await readSupDisplay(source(large)), undefined)
})

test('SUP byte sync, time seek, and embedded replay enter the previous acquisition including its palette updates', async () => {
  const file = track(8), io = source(file), size = BigInt(file.length), index = new SupIndex()
  const locate = (target, byte = false) => index.locate(io, size, target, byte, [])
  assert.equal((await locate(450000n)).pos, 0n)
  const later = await locate(900000n)
  assert.equal(later.pts, 720000n)
  assert.equal((await locate(450000n)).pos, 0n)
  assert.equal((await locate(5n, true)).pos, BigInt(sup(45000, display()).length))
  assert.equal((await locate(1500000n)).pos, later.pos)
  const unknown = source(file)
  const read = unknown.readBuffer
  unknown.readBuffer = length => {
    if (unknown.getPos() === size) throw Error('EOF')
    return read(length)
  }
  assert.equal((await index.locate(unknown, 0n, 1500000n, false, [], () => unknown.getPos() === size)).pos, later.pos)
  const history = new History()
  await io.seek(0n)
  while (io.getPos() < size) {
    const packet = await readSupDisplay(io)
    history.append({ streamIndex: 2, data: packet.data, sideData: [] }, packet.pts, 0n)
  }
  assert.equal(history.replay(2, 900000n, 'pgs').length, 2)
  assert.equal(history.replay(2, 450000n, 'pgs').length, 5)
})

test('Matroska media compression retains the stricter subtitle limit and validates encoding scopes', async () => {
  const data = Buffer.alloc(subtitleBlockLimit + 1, 0x5a)
  const encoded = deflateSync(data)
  const codecPrivate = Buffer.from([1, 2, 3])
  const entries = contentEncodings([{ order: 0, scope: 1, compression: {} },
    { order: 1, scope: 2, compression: { algo: 3, settings: { data: codecPrivate } } }])
  assert.equal(await decodeContentData(encoded, entries, 1), null)
  assert.deepEqual(Buffer.from(await decodeContentData(encoded, entries, 1, mediaBlockLimit)), data)
  assert.deepEqual([...await decodeContentData(Uint8Array.of(4), entries, 2, mediaBlockLimit)], [1, 2, 3, 4])
  assert.equal(await decodeContentData(encoded.subarray(0, -2), entries, 1, mediaBlockLimit), null)
  assert.equal(contentEncodings([{ compression: {}, encryption: {} }]), null)
  assert.equal(contentEncodings([{ scope: 4, compression: {} }]), null)
  assert.equal(contentEncodings([]), null)
})
