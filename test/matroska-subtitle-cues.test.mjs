import assert from 'node:assert/strict'
import test from 'node:test'
import { subtitlesAtSeek } from '../packages/avformat/src/formats/matroska/subtitleCues.ts'

const cues = [
  { time: 0n, pos: [{ track: 1, pos: 100n, relative: 8n }, { track: 2, pos: 100n, relative: 120n, duration: 6000n }] },
  { time: 1000n, pos: [{ track: 2, pos: 200n, relative: 15n, duration: 100n }, { track: 3, pos: 200n, relative: 50n, duration: 4500n }] },
  { time: 2000n, pos: [{ track: 1, pos: 300n }] },
]
const tracks = new Set([2, 3])

test('reads overlapping subtitle blocks ahead of the media keyframe and excludes expired or same-cluster blocks', () => {
  const seek = subtitlesAtSeek(cues, tracks, 2000n, 300n)
  assert.equal(seek.cluster, 300n)
  assert.deepEqual(seek.blocks, [
    { track: 2, cluster: 100n, relative: 120n, time: 0n, duration: 6000n },
    { track: 3, cluster: 200n, relative: 50n, time: 1000n, duration: 4500n },
  ])
  assert.equal(subtitlesAtSeek(cues, tracks, 6000n, 300n).blocks.length, 0)
  assert.equal(subtitlesAtSeek(cues, tracks, 1000n, 200n).blocks.length, 1)
  assert.equal(subtitlesAtSeek(cues, new Set(), 2000n, 300n).blocks.length, 0)
})

test('falls back to the earliest cluster with an active, unaddressed block without emitting duplicates', () => {
  const olderIndex = [...cues, { time: 2000n, pos: [{ track: 2, pos: 200n, duration: 2500n }] }]
  const seek = subtitlesAtSeek(olderIndex, tracks, 3000n, 400n)
  assert.equal(seek.cluster, 200n)
  assert.deepEqual(seek.blocks.map(cue => cue.track), [2])
})
