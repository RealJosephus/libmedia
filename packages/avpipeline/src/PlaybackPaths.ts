// The workers share numeric tags through Stats. Report a backend only after it
// produces a frame, since probing or opening the preferred decoder can fail.
export const DecoderPath = { WebCodecs: 1, WASM: 2 } as const
export const RenderPath = { Canvas2D: 1, WebGL: 2, WebGPU: 3, WritableStream: 4 } as const

function name(paths: Record<string, number>, tag: number) {
  return Object.keys(paths).find((key) => paths[key] === tag)
}

export function playbackPaths(
  stats: { videoDecoderPath: number, audioDecoderPath: number, videoRenderPath: number },
  mse: boolean, video: boolean, audio: boolean
) {
  return {
    videoDecoder: video ? (mse ? 'MSE' : name(DecoderPath, stats.videoDecoderPath)) : undefined,
    audioDecoder: audio ? (mse ? 'MSE' : name(DecoderPath, stats.audioDecoderPath)) : undefined,
    videoRenderer: video ? (mse ? 'HTMLVideoElement' : name(RenderPath, stats.videoRenderPath)) : undefined
  }
}
