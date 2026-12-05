import assert from 'node:assert/strict'
import test from 'node:test'
import { configureAudioDestination, webAudioSpeakerMask } from '../packages/avutil/src/function/webAudioChannels.ts'

test('prepares the speaker output for every selectable track and respects a fixed destination', () => {
  const surround = { channelCount: 2, maxChannelCount: 8 }
  assert.equal(configureAudioDestination(surround, [2, 6]), 6)
  assert.equal(surround.channelCount, 6)
  assert.equal(configureAudioDestination(surround, [1]), 1)
  assert.equal(surround.channelCount, 6)
  assert.equal(configureAudioDestination({ channelCount: 2, maxChannelCount: 2 }, [6]), 2)
  assert.equal(configureAudioDestination({ channelCount: 4, maxChannelCount: 0 }, [8]), 4)
  assert.equal(configureAudioDestination(Object.freeze({ channelCount: 2, maxChannelCount: 6 }), [6]), 2)
  assert.equal(configureAudioDestination(surround, []), 2)
})

test('uses the Web Audio speaker arrangement for mono, stereo, quad and 5.1 output', () => {
  assert.deepEqual([1, 2, 4, 6, 8].map(webAudioSpeakerMask), [4n, 3n, 0x603n, 0x60fn, 0n])
})
