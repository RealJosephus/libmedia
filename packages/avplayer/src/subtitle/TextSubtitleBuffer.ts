export interface TextSubtitleCue {
  start: number
  end: number
  text: string
  webvtt: boolean
}

/** Cue times are in the original track clock. Cache the exact membership
 * interval so a paused or unchanged frame allocates no new layout input. */
export default class TextSubtitleBuffer {
  private cues: TextSubtitleCue[] = []
  private visible: readonly TextSubtitleCue[] = []
  private from = Infinity
  private until = -Infinity
  private ahead = 0

  reset() {
    this.cues = []
    this.visible = []
    this.from = Infinity
  }

  append(start: bigint, duration: bigint, text: string, webvtt: boolean, position: bigint) {
    if (duration <= 0n) return
    if (this.cues.length >= 64 && this.cues.length % 64 === 0) {
      this.cues = this.cues.filter(cue => cue.end > Number(position) - 60000)
    }
    this.cues.push({ start: Number(start), end: Number(start + duration), text, webvtt })
    this.from = Infinity
  }

  read(time: number, ahead = 0): readonly TextSubtitleCue[] {
    if (!Number.isFinite(ahead) || ahead < 0) ahead = 0
    if (time >= this.from && time < this.until && ahead === this.ahead) return this.visible
    this.ahead = ahead
    this.from = -Infinity
    this.until = Infinity
    const active: TextSubtitleCue[] = []
    for (const cue of this.cues) {
      if (time >= cue.end) this.from = Math.max(this.from, cue.end)
      else if (time < cue.start - ahead) this.until = Math.min(this.until, cue.start - ahead)
      else {
        this.from = Math.max(this.from, cue.start - ahead)
        this.until = Math.min(this.until, cue.end)
        active.push(cue)
      }
    }
    if (active.length !== this.visible.length || active.some((cue, i) => cue !== this.visible[i])) this.visible = active
    return this.visible
  }
}
