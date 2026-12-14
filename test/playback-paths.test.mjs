import assert from 'node:assert/strict'
import test from 'node:test'
import { DecoderPath, RenderPath, playbackPaths } from '../packages/avpipeline/src/PlaybackPaths.ts'

test('playback paths follow decoder and renderer fallback independently', () => {
  const stats = { videoDecoderPath: 0, audioDecoderPath: 0, videoRenderPath: 0 }
  const sample = () => playbackPaths(stats, false, true, true)
  assert.deepEqual(sample(), { videoDecoder: undefined, audioDecoder: undefined, videoRenderer: undefined })
  stats.videoDecoderPath = DecoderPath.WebCodecs
  stats.audioDecoderPath = DecoderPath.WASM
  stats.videoRenderPath = RenderPath.WebGPU
  assert.deepEqual(sample(), { videoDecoder: 'WebCodecs', audioDecoder: 'WASM', videoRenderer: 'WebGPU' })
  stats.videoDecoderPath = DecoderPath.WASM
  stats.videoRenderPath = RenderPath.WebGL
  assert.deepEqual(sample(), { videoDecoder: 'WASM', audioDecoder: 'WASM', videoRenderer: 'WebGL' })
  assert.deepEqual(playbackPaths(stats, true, true, false),
    { videoDecoder: 'MSE', audioDecoder: undefined, videoRenderer: 'HTMLVideoElement' })
  assert.deepEqual(playbackPaths(stats, false, false, true),
    { videoDecoder: undefined, audioDecoder: 'WASM', videoRenderer: undefined })
})
