// A decoder can return a shorter first frame after applying OpusHead pre-skip.
// Intersect the actual PCM timestamps with packet padding instead of assuming
// a 1:1 relationship between encoded chunks and AudioData callbacks.
export default class AudioPadding {
  private intervals: { start: number, end: number }[] = []

  public add(timestamp: number, duration: number, rate: number, start: number, end: number) {
    if (timestamp === -1 || !rate || duration <= 0) {
      return
    }
    const limit = timestamp + duration
    if (start) {
      this.intervals.push({ start: timestamp, end: Math.min(limit, timestamp + start * 1e6 / rate) })
    }
    if (end) {
      this.intervals.push({ start: Math.max(timestamp, limit - end * 1e6 / rate), end: limit })
    }
  }

  public clear() {
    this.intervals.length = 0
  }

  public apply(frame: AudioData, receive: (audio: AudioData) => void) {
    if (!this.intervals.length) {
      receive(frame)
      return
    }
    const { timestamp, sampleRate, numberOfFrames, numberOfChannels, format } = frame
    const sample = (time: number) => Math.round((time - timestamp) * sampleRate / 1e6)
    let offset = 0
    const copy = (stop: number) => {
      const frameCount = stop - offset
      if (frameCount <= 0) {
        return
      }
      const planes = format.endsWith('-planar') ? numberOfChannels : 1
      const options = { frameOffset: offset, frameCount, planeIndex: 0 }
      const stride = frame.allocationSize(options)
      const data = new Uint8Array(planes * stride)
      for (let i = 0; i < planes; i++) {
        options.planeIndex = i
        frame.copyTo(data.subarray(i * stride, (i + 1) * stride), options)
      }
      receive(new AudioData({
        data, format, sampleRate, numberOfChannels, numberOfFrames: frameCount,
        timestamp: timestamp + Math.round(offset * 1e6 / sampleRate)
      }))
    }
    try {
      while (this.intervals.length) {
        const { start, end } = this.intervals[0]
        const first = sample(start)
        if (first >= numberOfFrames) {
          break
        }
        const after = sample(end)
        if (after > 0) {
          copy(first)
          offset = Math.max(offset, after)
        }
        if (after > numberOfFrames) {
          break
        }
        this.intervals.shift()
      }
      if (!offset) {
        receive(frame)
        return
      }
      copy(numberOfFrames)
    }
    finally {
      if (offset) {
        frame.close()
      }
    }
  }
}
