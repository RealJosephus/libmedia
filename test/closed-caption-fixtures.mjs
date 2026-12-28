import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const parity = value => value | ((value.toString(2).split('1').length & 1) << 7)
export const pair = (a, b, field = 1) => [0xfb + field, parity(a), parity(b)]
export function service(number, commands) {
  assert.ok(number >= 1 && number <= 63 && commands.length && commands.length <= 31)
  return [Math.min(number, 7) * 32 + commands.length, ...number < 7 ? [] : [0xc0 | number], ...commands]
}
export function dtvcc(sequence, ...blocks) {
  const payload = blocks.flat()
  if (!(payload.length & 1)) payload.push(0)
  const size = (payload.length + 1) >> 1
  assert.ok(size <= 64)
  const units = [255, sequence << 6 | size & 63, payload[0]]
  for (let at = 1; at < payload.length; at += 2) units.push(254, payload[at], payload[at + 1])
  return units
}
export function t35(triples) {
  assert.ok(triples.length <= 93 && !(triples.length % 3))
  return [0xb5, 0, 0x31, 0x47, 0x41, 0x39, 0x34, 3, 0x40 | triples.length / 3, 255, ...triples, 255]
}
export function escapeRbsp(bytes) {
  const escaped = []
  for (const byte of bytes) {
    if (byte <= 3 && escaped.at(-1) === 0 && escaped.at(-2) === 0) escaped.push(3)
    escaped.push(byte)
  }
  return escaped
}

/** Mux a real elementary video stream. Insert the SEI after each access
 * unit delimiter, before the VCL NAL units. No sidecar or data track. */
export function captionVideo(events, duration = 18) {
  const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i',
    'color=black:s=320x180:r=12:d=' + duration, '-an', '-c:v', 'libx264', '-x264-params', 'aud=1',
    '-profile:v', 'baseline', '-g', '12', '-bf', '0', '-f', 'h264', 'pipe:1'])
  const aud = Buffer.from([0, 0, 1, 9])
  const chunks = []
  let frame = 0, start = 0
  for (let at = raw.indexOf(aud); at >= 0; at = raw.indexOf(aud, at + aud.length)) {
    const triples = events.get(frame++)
    if (!triples) continue
    const payload = t35(triples)
    chunks.push(raw.subarray(start, at + 5), Buffer.from([0, 0, 0, 1, 6, ...escapeRbsp([4, payload.length, ...payload, 0x80])]))
    start = at + 5
  }
  assert.equal(frame, duration * 12)
  return Buffer.concat([...chunks, raw.subarray(start)])
}

export const define = [0x98, 0x38, 70, 105, 0x71, 31, 9]
export const show = n => [...define, 0x80, 0x41, n, 3]
export function programme() {
  const events = new Map()
  for (const [sequence, frame] of [1, 73, 145].entries()) {
    const packet = dtvcc(sequence, service(9, show(49 + sequence)))
    events.set(frame, [...pair(0x14, 0x20), ...pair(0x41, 49 + sequence), ...pair(0x14, 0x2f), ...packet.slice(0, 6)])
    events.set(frame + 1, packet.slice(6))
  }
  events.set(156, dtvcc(3, service(21, show(0x4c))))
  return captionVideo(events)
}
