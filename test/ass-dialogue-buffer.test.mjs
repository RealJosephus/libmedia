import assert from 'node:assert/strict'
import test from 'node:test'
import AssDialogueBuffer from '../packages/avplayer/src/subtitle/AssDialogueBuffer.ts'

test('streams new packets once, keeps overlapping lines at compaction and drops the old generation on seek', () => {
  const buffer = new AssDialogueBuffer()
  buffer.reset('[Events]')
  buffer.append('Dialogue: first', 9000n, 0n)
  const initial = buffer.read(-1, 0)
  assert.equal(initial.header, '[Events]')
  assert.equal(initial.dialogues, 'Dialogue: first\n')
  assert.equal(buffer.read(initial.generation, initial.count), null)
  buffer.append('Dialogue: short', 2n, 1n)
  const next = buffer.read(initial.generation, initial.count)
  assert.equal(next.header, undefined)
  assert.equal(next.dialogues, 'Dialogue: short\n')
  for (let n = 2; n < 64; n++) buffer.append('Dialogue: ' + n, BigInt(n + 1), BigInt(n))
  const compact = buffer.read(next.generation, next.count)
  assert.equal(compact.header, '[Events]')
  assert.equal(compact.dialogues, 'Dialogue: first\nDialogue: 63\n')
  buffer.reset()
  const seek = buffer.read(compact.generation, compact.count)
  assert.equal(seek.header, '[Events]')
  assert.equal(seek.count, 0)
  assert.equal(seek.dialogues, '')
  buffer.reset('[Script Info]')
  assert.equal(buffer.read(seek.generation, 0).header, '[Script Info]')
})
