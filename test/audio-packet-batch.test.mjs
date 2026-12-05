import assert from 'node:assert/strict'
import test from 'node:test'
import takeAudioBatch from '../packages/avpipeline/src/takeAudioBatch.ts'

test('bounds each shared-memory reply and leaves the end marker for the next pull', () => {
  const refs = Array.from({ length: 19 }, (_, i) => BigInt(i + 1))
  const queue = [...refs, -1n, 20n]
  assert.deepEqual(takeAudioBatch(queue), refs.slice(0, 16))
  assert.deepEqual(takeAudioBatch(queue), refs.slice(16))
  assert.equal(takeAudioBatch(queue), undefined)
  assert.deepEqual(queue, [-1n, 20n])
})

test('keeps empty queues, scalar replies and pending stream changes on their original path', () => {
  for (const queue of [[], [5], [5, -1, 7], [0, 6, 8]]) {
    const initial = [...queue]
    assert.equal(takeAudioBatch(queue), undefined)
    assert.deepEqual(queue, initial)
  }
  const queue = [9, 8, 0, 12]
  assert.deepEqual(takeAudioBatch(queue), [9, 8])
  assert.deepEqual(queue, [0, 12])
})
