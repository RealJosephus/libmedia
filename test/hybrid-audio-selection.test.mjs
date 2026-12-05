import assert from 'node:assert/strict'
import test from 'node:test'
import { selectHybridAudio } from '../packages/avplayer/src/function/selectHybridAudio.ts'

test('preserves the preferred embedded audio ID when one clear track needs separate decoding', () => {
  const first = { id: 8, encrypted: false, independent: true }
  const main = { id: 0, encrypted: false, independent: false }
  assert.equal(selectHybridAudio([first, main], 0), 0)
  assert.equal(selectHybridAudio([first, main], 99), 8)
  assert.equal(selectHybridAudio([main], 0), -1)
  assert.equal(selectHybridAudio([first, { ...main, encrypted: true }], 8), -1)
  assert.equal(selectHybridAudio([], 0), -1)
})
