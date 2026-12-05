import assert from 'node:assert/strict'
import test from 'node:test'
import takeAudioPacketBatch from '../packages/avpipeline/src/takeAudioPacketBatch.ts'

test('bounds each shared-memory reply and leaves the end marker for the next pull', () => {
  const refs = Array.from({ length: 19 }, (_, i) => BigInt(i + 1))
  const queue = [...refs, -1n, 20n]
  assert.deepEqual(takeAudioPacketBatch(queue), refs.slice(0, 16))
  assert.deepEqual(takeAudioPacketBatch(queue), refs.slice(16))
  assert.equal(takeAudioPacketBatch(queue), undefined)
  assert.deepEqual(queue, [-1n, 20n])
})

test('keeps empty queues, scalar replies and pending stream changes on their original path', () => {
  for (const queue of [[], [5], [5, -1, 7], [0, 6, 8]]) {
    const initial = [...queue]
    assert.equal(takeAudioPacketBatch(queue), undefined)
    assert.deepEqual(queue, initial)
  }
  const queue = [9, 8, 0, 12]
  assert.deepEqual(takeAudioPacketBatch(queue), [9, 8])
  assert.deepEqual(queue, [0, 12])
})
