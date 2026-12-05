import assert from 'node:assert/strict'
import test from 'node:test'
import { selectInitialAudioTrack } from '../packages/avplayer/src/function/selectInitialAudioTrack.ts'

test('selects an initial audio stream by its public ID and leaves automatic selection to the player', () => {
  const streams = [{ id: 8, type: 'video' }, { id: 0, type: 'audio' }, { id: 13, type: 'audio' }]
  const select = id => selectInitialAudioTrack(streams, id, stream => stream.type === 'audio')
  assert.equal(select(13), streams[2])
  assert.equal(select(0), streams[1])
  assert.equal(select(undefined), undefined)
  assert.throws(() => select(2), /Unknown audio stream ID 2/)
  assert.throws(() => select(8), /Unknown audio stream ID 8/)
})
