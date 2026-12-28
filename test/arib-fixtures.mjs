import assert from 'node:assert/strict'

// Both captions share one private PES. Tags are deliberately sparse.
export function group(id, data, link = 0, last = 0) {
  const part = Buffer.from([id, link, last, data.length >> 8, data.length & 255, ...data, 0, 0])
  let crc = 0
  for (const byte of part.subarray(0, -2)) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit++) crc = (crc << 1 ^ (crc & 0x8000 ? 0x1021 : 0)) & 65535
  }
  part.writeUInt16BE(crc, part.length - 2)
  return part
}

export const management = group(0, [
  0x3f, 2, 0x10, ...Buffer.from('jpn'), 0x84, 0x7c, 0, ...Buffer.from('por'), 0x84, 0, 0, 0
])

export function statement(tag, text) {
  const body = Buffer.from(text)
  return group((tag + 1) << 2, [0x3f, 0, 0, 5 + body.length, 0x1f, 0x20, 0, 0, body.length, ...body])
}

function pmt(packet) {
  const start = 5 + packet[4]
  assert.equal(packet[start], 2)
  const length = packet.readUInt16BE(start + 1) & 4095
  const stream = Buffer.from([6, 0xe1, 0x20, 0xf0, 7, 0x52, 1, 0x30, 0xfd, 2, 0, 8])
  const end = start + length - 1 + stream.length
  assert.ok(end + 4 <= 188)
  stream.copy(packet, start + length - 1)
  packet.writeUInt16BE(0xb000 | (length + stream.length), start + 1)
  let crc = 0xffffffff
  for (const byte of packet.subarray(start, end)) {
    crc ^= byte << 24
    for (let i = 0; i < 8; i++) crc = crc << 1 ^ (crc < 0 ? 0x04c11db7 : 0)
  }
  packet.writeUInt32BE(crc >>> 0, end)
}

function pes(n, ticks, data) {
  const payload = Buffer.from([0, 0, 1, 0xbd, 0, 11 + data.length, 0x84, 0x80, 5,
    0x21 | (ticks >>> 29 & 14), ticks >>> 22, 1 | (ticks >>> 14 & 254), ticks >>> 7, 1 | (ticks << 1 & 254),
    0x80, 0xff, 0xf0, ...data])
  const packet = Buffer.alloc(188, 0xff)
  const padding = 183 - payload.length
  assert.ok(padding > 0)
  packet.set([0x47, 0x41, 0x20, 0x30 | (n & 15), padding, 0])
  payload.copy(packet, 5 + padding)
  return packet
}

export function multiplex(video) {
  const packets = []
  let counter = 0, frame = 0
  for (let at = 0; at < video.length; at += 188) {
    const packet = video.subarray(at, at + 188)
    assert.equal(packet[0], 0x47)
    const pid = packet.readUInt16BE(1) & 0x1fff
    if (pid === 0x1000) pmt(packet)
    packets.push(packet)
    if (pid === 0x100 && packet[1] & 0x40) {
      if (!(frame % 24)) {
        const pts = frame * 7500
        packets.push(pes(counter++, pts, management))
        packets.push(pes(counter++, pts + 9000, statement(0, '\f日本語')))
        packets.push(pes(counter++, pts + 18000, statement(3, '\fOlá')))
      }
      frame++
    }
  }
  assert.ok(counter >= 6)
  return Buffer.concat(packets)
}
