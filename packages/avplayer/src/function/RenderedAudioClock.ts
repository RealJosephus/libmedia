/** A span of source audio scheduled in Web Audio context time. All values are seconds. */
export interface RenderedAudioSpan {
  contextTime: number
  mediaTime: number
  duration: number
}

export default class RenderedAudioClock {
  private spans: RenderedAudioSpan[] = []

  read(context: Pick<AudioContext, 'currentTime' | 'getOutputTimestamp' | 'outputLatency' | 'baseLatency'>) {
    const stamp = context.getOutputTimestamp?.()
    const now = performance.now()
    const current = context.currentTime
    const latency = context.outputLatency || context.baseLatency || 0
    // A media session can report fresh performanceTime values with contextTime
    // stuck at zero. Map the running context to scheduled PCM in that case.
    if (stamp && stamp.contextTime != null && stamp.performanceTime != null
      && stamp.contextTime > 0 && stamp.contextTime <= current + 0.05
      && current - stamp.contextTime <= Math.max(1, latency + 0.5)
      && Math.abs(now - stamp.performanceTime) <= 250) {
      return this.at(stamp.contextTime, stamp.performanceTime)
    }
    return this.at(current - latency, now)
  }

  add(span: RenderedAudioSpan, outputLatency: number) {
    // Keep enough history for high-latency output devices such as Bluetooth headsets.
    const cutoff = span.contextTime - Math.max(1, outputLatency + 0.5)
    while (this.spans.length && this.spans[0].contextTime + this.spans[0].duration < cutoff) {
      this.spans.shift()
    }
    const previous = this.spans[this.spans.length - 1]
    if (previous && previous.contextTime + previous.duration > span.contextTime) {
      previous.duration = Math.max(0, span.contextTime - previous.contextTime)
    }
    if (span.duration > 0) {
      this.spans.push(span)
    }
  }

  at(contextTime: number, performanceTime: number) {
    for (let i = this.spans.length - 1; i >= 0; i--) {
      const span = this.spans[i]
      const elapsed = contextTime - span.contextTime
      if (elapsed < 0) {
        continue
      }
      if (elapsed >= span.duration) {
        return null
      }
      return { mediaTime: span.mediaTime + elapsed, performanceTime }
    }
    return null
  }
}
