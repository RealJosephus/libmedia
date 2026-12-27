import assert from 'node:assert/strict'
import test from 'node:test'
import SubtitlePacketReader from '../packages/avplayer/src/subtitle/SubtitlePacketReader.ts'

test('retires old subtitle pulls before a seek and consumes the first cue at the new position', async () => {
  const reader = new SubtitlePacketReader()
  const received = [], calls = []
  let deliver, confirm
  const port = { request(method) {
    calls.push(method)
    if (method === 'pull') return new Promise(resolve => { deliver = resolve })
    return new Promise(resolve => { confirm = resolve })
  } }
  reader.read(port, packet => received.push(packet))
  reader.read(port, () => assert.fail('duplicate read'))
  let moved = false
  const seek = reader.cancel(port).then(() => { moved = true })
  confirm()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(moved, false)
  deliver('retired')
  await seek
  const fresh = reader.read(port, packet => received.push(packet))
  deliver('opening dialogue')
  await fresh
  await reader.cancel(port)
  assert.deepEqual(calls, ['pull', 'cancelPull', 'pull'])
  assert.deepEqual(received, ['retired', 'opening dialogue'])
})

test('bitmap pulls identify buffered packets without changing cancellation or ordinary subtitle replies', async () => {
  const reader = new SubtitlePacketReader()
  const calls = [], packets = [], serialized = { pts: 4200n, data: Uint8Array.of(0x16) }
  let release
  const replies = [{ bufferedSubtitle: 80 }, { bufferedSubtitle: serialized }, 96]
  const port = { request: async (method, params) => {
    calls.push([method, params])
    if (method === 'cancelPull') return release(-1)
    return replies.length ? replies.shift() : new Promise(resolve => { release = resolve })
  } }
  const accept = (packet, pending) => packets.push([packet, pending])
  for (let i = 0; i < 3; i++) await reader.read(port, accept, true)
  const waiting = reader.read(port, accept, true)
  await reader.cancel(port)
  await waiting
  replies.push(serialized)
  await reader.read(port, accept)
  assert.deepEqual(packets, [[80, true], [serialized, true], [96, false], [-1, false], [serialized, false]])
  assert.deepEqual(calls[0], ['pull', { bitmapBacklog: true }])
  assert.deepEqual(calls.slice(-2), [['cancelPull', undefined], ['pull', undefined]])
})

test('an outstanding pull on another subtitle stream cannot suppress the selected stream', async () => {
  const reader = new SubtitlePacketReader()
  let retire
  const previous = { request: () => new Promise(resolve => { retire = resolve }) }
  const packet = reader.read(previous, () => {})
  const selected = { request: async () => 'new track' }
  await reader.read(selected, line => assert.equal(line, 'new track'))
  retire()
  await packet
})
