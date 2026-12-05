import assert from 'node:assert/strict'
import test from 'node:test'
import { observeStreaming } from '../packages/avplayer/src/function/managedStreaming.ts'
import contiguousBufferedTime from '../packages/avrender/src/track/contiguousBufferedTime.ts'

test('creates the source buffers before fetching and follows managed demand until detached', () => {
  const source = Object.assign(new EventTarget(), { streaming: false, onstartstreaming: null })
  const calls = []
  const stop = observeStreaming(source, () => calls.push('buffers'), () => calls.push('mux'), enabled => calls.push(enabled))
  const emit = name => source.dispatchEvent(new Event(name))
  emit('sourceopen')
  assert.deepEqual(calls, [false, 'buffers'])
  emit('startstreaming')
  emit('endstreaming')
  emit('startstreaming')
  emit('sourceopen')
  stop()
  emit('endstreaming')
  assert.deepEqual(calls, [false, 'buffers', true, 'mux', false, true])
})

test('accepts demand before sourceopen and starts ordinary MSE without managed events', () => {
  for (const managed of [false, true]) {
    const source = new EventTarget()
    if (managed) Object.assign(source, { streaming: false, onstartstreaming: null })
    const events = []
    const stop = observeStreaming(source, () => events.push('buffers'), () => events.push('start'), () => {})
    source.dispatchEvent(new Event('startstreaming'))
    assert.deepEqual(events, [])
    source.dispatchEvent(new Event('sourceopen'))
    assert.deepEqual(events, ['buffers', 'start'])
    stop()
  }
})

test('buffer pressure and playhead checks immediately reflect disjoint ranges after eviction', () => {
  const spans = [[0, 4], [6, 8], [12, 19]]
  const ranges = { get length() { return spans.length }, start: i => spans[i][0], end: i => spans[i][1] }
  assert.equal(contiguousBufferedTime(ranges, 3.5), 0.5)
  assert.equal(contiguousBufferedTime(ranges, 4), 0)
  assert.equal(contiguousBufferedTime(ranges, 5), 0)
  assert.equal(contiguousBufferedTime(ranges, 6), 2)
  spans.splice(1, 1)
  assert.equal(contiguousBufferedTime(ranges, 6), 0)
  assert.equal(contiguousBufferedTime(ranges, 13), 6)
})
