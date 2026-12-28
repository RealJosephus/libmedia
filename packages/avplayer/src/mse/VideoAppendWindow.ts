/** Bound the amount of remuxed VOD video passed to a SourceBuffer in one append. */
export default class VideoAppendWindow {
  private frames = 0
  private started = 0

  add(now: number) {
    if (this.frames === 0) {
      this.started = now
    }
    this.frames++
  }

  ready(now: number, bufferedSeconds: number, bytes: number) {
    return this.frames > 0 && (
      bufferedSeconds < 0.5 || this.frames >= 4 || bytes >= 512 * 1024 || now - this.started >= 50
    )
  }

  reset() {
    this.frames = 0
  }
}
