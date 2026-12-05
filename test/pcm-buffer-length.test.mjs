import assert from 'node:assert/strict'
import test from 'node:test'
import pcmBufferLength from '../packages/avrender/src/pcm/audioWorklet/pcmBufferLength.ts'

test('gives a clocked soundtrack enough PCM for late pulls and retains ordinary output defaults', () => {
  for (const desktop of [false, true]) {
    const quanta = pcmBufferLength(undefined, true, desktop)
    assert.equal(quanta * 128 / 48000, 0.128)
    assert.equal(pcmBufferLength(undefined, false, desktop), desktop ? 10 : 20)
    for (const invalid of [-4, 0, 3.5, NaN, Infinity]) assert.equal(pcmBufferLength(invalid, true, desktop), quanta)
    assert.equal(pcmBufferLength(8, true, desktop), 8)
  }
})
