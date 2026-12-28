import assert from 'node:assert/strict'
import test from 'node:test'
import { opusBlockStart, opusDiscard, opusSamples } from '../packages/avformat/src/formats/matroska/opusTiming.ts'
import AudioPadding from '../packages/avcodec/src/webcodec/AudioPadding.ts'

test('Matroska Opus follows the sample grid across zero and keeps real gaps', () => {
  const scale = 1000000n, delay = 6500000n
  const head = opusBlockStart(0n, scale, delay)
  assert.equal(head, -312n)
  assert.equal(opusBlockStart(21n, scale, delay, head + 960n), 648n)
  assert.equal(opusBlockStart(21n, scale, delay), 696n)
  assert.equal(opusBlockStart(42n, scale, delay, 1608n), 1704n)
  assert.equal(opusBlockStart(40n, scale, delay, 3840n), 1608n)
  assert.equal(opusSamples(20833n), 1n)
  assert.equal(opusSamples(-20833n), -1n)
  assert.equal(opusSamples(3000000000000000000n), 144000000000000n)
})

test('signed padding is consumed on the correct side of the lace across packet boundaries', () => {
  assert.deepEqual(opusDiscard([960, 960, 480], 13500000n), [
    { start: 0, end: 0 }, { start: 0, end: 168 }, { start: 0, end: 480 }
  ])
  assert.deepEqual(opusDiscard([480, 960, 960], -13500000n), [
    { start: 480, end: 0 }, { start: 168, end: 0 }, { start: 0, end: 0 }
  ])
})

test('WebCodecs trims decoded intervals across grouped and split planar or packed buffers', t => {
  const padding = new AudioPadding()
  const output = []
  const receive = frame => output.push(frame)
  const original = globalThis.AudioData
  t.after(() => {
    if (original) globalThis.AudioData = original
    else delete globalThis.AudioData
  })
  globalThis.AudioData = class {
    constructor(options) { Object.assign(this, options) }
  }
  function frame(timestamp, numberOfFrames, format = 'u8-planar') {
    return {
      format, numberOfFrames, timestamp, sampleRate: 48000, numberOfChannels: 2, closed: false,
      allocationSize({ frameCount }) { return frameCount * (format === 'u8' ? 2 : 1) },
      copyTo(dest, { frameOffset, planeIndex }) {
        for (let i = 0; i < dest.length; i++) dest[i] = planeIndex * 100 + this.allocationSize({ frameCount: frameOffset }) + i
      },
      close() { this.closed = true }
    }
  }
  padding.add(-6500, 20000, 48000, 312, 0)
  const primed = frame(0, 648)
  padding.apply(primed, receive)
  assert.equal(output.pop(), primed)
  assert.equal(primed.closed, false)
  padding.add(13500, 20000, 48000, 3, 648)
  const first = frame(13500, 7)
  padding.apply(first, receive)
  assert.equal(first.closed, true)
  assert.deepEqual([...output[0].data], [3, 4, 5, 6, 103, 104, 105, 106])
  assert.equal(output.pop().timestamp, 13563)
  const rest = frame(13646, 953, 'u8')
  padding.apply(rest, receive)
  assert.equal(rest.closed, true)
  assert.equal(output[0].numberOfFrames, 305)
  assert.equal(output.pop().data.length, 610)
  padding.add(33500, 20000, 48000, 960, 0)
  const silent = frame(33500, 960)
  padding.apply(silent, receive)
  assert.equal(output.length, 0)
  assert.equal(silent.closed, true)
  padding.add(53500, 20000, 48000, 0, 100)
  padding.clear()
  const afterSeek = frame(53500, 960)
  padding.apply(afterSeek, receive)
  assert.equal(output.pop(), afterSeek)
})
