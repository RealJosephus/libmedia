import assert from 'node:assert/strict'
import test from 'node:test'
import AudioFrameReader from '../packages/avpipeline/src/AudioFrameReader.ts'

test('clocked and scalar consumers share ordered frames without extra decoder requests', async () => {
  const calls = [], released = []
  const replies = [[1n, 2n, 3n], 4n, -1n]
  const reader = new AudioFrameReader(async clocked => {
    calls.push(clocked)
    return replies.shift()
  }, () => assert.fail('idle reader requested cancellation'), frame => released.push(frame), -2n)
  assert.deepEqual(await Promise.all([reader.read(true), reader.read(false)]), [1n, 2n])
  assert.equal(await reader.read(false), 3n)
  assert.equal(await reader.read(false), 4n)
  assert.equal(await reader.read(true), -1n)
  await reader.reset(true)
  assert.equal(await reader.read(true), -2n)
  assert.deepEqual(calls, [true, false, true])
  assert.deepEqual(released, [])
})

test('seek and close release queued and racing references once, preserving decoder errors', async () => {
  const released = []
  let settle, cancelled = 0
  const replies = [[1, 2, 3], new Promise(resolve => { settle = resolve }), [7, 8], new Error('decoder disconnected')]
  const reader = new AudioFrameReader(async () => {
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return reply
  }, async () => { cancelled++; settle([4, 5, 6]) }, frame => released.push(frame), -2)
  assert.equal(await reader.read(true), 1)
  await reader.reset()
  assert.deepEqual(released, [2, 3])
  const stale = reader.read(true)
  await reader.reset()
  assert.equal(await stale, -2)
  assert.equal(cancelled, 1)
  assert.equal(await reader.read(false), 7)
  assert.equal(await reader.read(true), 8)
  await assert.rejects(reader.read(true), /decoder disconnected/)
  await reader.reset(true)
  await reader.reset(true)
  assert.deepEqual(released, [2, 3, 4, 5, 6])
})

test('closing a pending read waits for the demux result and never releases an error as a pointer', async () => {
  let settle, cancelled = false
  const reader = new AudioFrameReader(() => new Promise(resolve => { settle = resolve }),
    async () => { cancelled = true }, () => assert.fail('released an error'), -2)
  const pending = reader.read(true)
  let closed = false
  const closing = reader.reset(true).then(() => { closed = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(cancelled)
  assert.equal(closed, false)
  settle(-1)
  await closing
  assert.equal(await pending, -2)
  assert.equal(await reader.read(false), -2)
})
