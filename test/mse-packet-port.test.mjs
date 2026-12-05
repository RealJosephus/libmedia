import assert from 'node:assert/strict'
import test from 'node:test'
import MsePacketPort from '../packages/avplayer/src/mse/MsePacketPort.ts'

test('cancels the outstanding demux request before closing and stops lookahead reads', async () => {
  const calls = [], packet = Promise.withResolvers(), ack = Promise.withResolvers()
  const reader = new MsePacketPort({
    request(method) {
      calls.push(method)
      return method === 'pull' ? packet.promise : ack.promise
    },
    destroy() { calls.push('close') }
  }, -1)
  const first = reader.read()
  const stopped = reader.stop().then(() => reader.destroy())
  assert.equal(await reader.read(), -1)
  assert.deepEqual(calls, ['pull', 'cancelPull'])
  packet.resolve(42)
  assert.equal(await first, 42)
  ack.resolve()
  await stopped
  assert.deepEqual(calls, ['pull', 'cancelPull', 'close'])
})

test('reports genuine read failures and never waits on an idle or unconnected demux port', async () => {
  const calls = []
  const reader = new MsePacketPort({
    request(method) { calls.push(method); return Promise.reject(Error('read failed')) },
    destroy() { calls.push('close') }
  }, -1)
  await assert.rejects(reader.read(), /read failed/)
  await reader.stop()
  reader.destroy()
  assert.deepEqual(calls, ['pull', 'close'])
})
