import assert from 'node:assert/strict'
import test from 'node:test'
import firstUnexpiredCue from '../packages/avformat/src/formats/subtitleSeek.ts'

test('resumes inside the final cue and finds earlier overlapping dialogues', () => {
  const cues = [{ start: 0n, end: 10000n }, { start: 1000n, end: 2000n }, { start: 4000n, end: 5000n },
    { start: 12000n, end: 14000n }]
  const seek = ts => firstUnexpiredCue(cues, ts, cue => cue.end)
  for (const [ts, index] of [[0n, 0], [4500n, 0], [9500n, 0], [10000n, 3], [11000n, 3], [13500n, 3], [14000n, 4], [18000n, 4]]) {
    assert.equal(seek(ts), index)
  }
  assert.equal(firstUnexpiredCue([], 0n, cue => cue.end), 0)
})
