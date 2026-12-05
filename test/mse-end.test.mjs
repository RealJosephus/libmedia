import assert from 'node:assert/strict'
import test from 'node:test'
import endWhenDrained from '../packages/avplayer/src/mse/endWhenDrained.ts'

test('signals end once every attached SourceBuffer has drained, including after a seek', () => {
  for (const types of [['audio'], ['video'], ['audio', 'video']]) {
    const remaining = new Set(types)
    const resource = type => types.includes(type) ? { track: { hasEnded: () => !remaining.has(type) } } : undefined
    let calls = 0
    const source = { readyState: 'open', endOfStream() { this.readyState = 'ended'; calls++ } }
    const end = () => endWhenDrained(source, resource('audio'), resource('video'))
    assert.equal(end(), false)
    for (const type of types) {
      remaining.delete(type)
      assert.equal(end(), remaining.size === 0)
    }
    assert.equal(end(), false)
    assert.equal(calls, 1)
    source.readyState = 'open'
    remaining.add(types[0])
    assert.equal(end(), false)
    remaining.clear()
    assert.equal(end(), true)
    assert.equal(calls, 2)
    source.readyState = 'closed'
    assert.equal(end(), false)
  }
})
