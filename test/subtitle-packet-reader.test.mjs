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
