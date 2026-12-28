export interface TextSubtitleCue {
  start: number
  end: number
  text: string
  webvtt: boolean
  identifier?: string
  settings?: string
  cue?: VTTCue
}

function percentage(text: string) {
  if (!/^\d+(?:\.\d+)?%$/.test(text)) {
    return null
  }
  const n = parseFloat(text)
  return n <= 100 ? n : null
}

/** Preserve the author's layout both for the built-in renderer and for a
 * host reading cues. Some engines only expose a subset of the cue setters. */
function makeCue(event: TextSubtitleCue) {
  if (typeof VTTCue !== 'function') {
    return
  }
  const cue = new VTTCue(event.start / 1000, event.end / 1000, event.text)
  if (event.identifier) {
    cue.id = event.identifier
  }
  const applied = new Set<string>()
  for (const token of (event.settings || '').split(/[ \t]+/)) {
    const colon = token.indexOf(':')
    if (colon < 1) {
      continue
    }
    const name = token.slice(0, colon)
    if (applied.has(name)) {
      continue
    }
    const [value, anchor] = token.slice(colon + 1).split(',')
    const percent = percentage(value)
    try {
      if (name === 'vertical' && (value === 'lr' || value === 'rl')) {
        cue.vertical = value
      }
      else if (name === 'align' && ['left', 'right', 'start', 'center', 'end'].includes(value)) {
        cue.align = value as VTTCue['align']
      }
      else if (name === 'size' && percent !== null) {
        cue.size = percent
      }
      else if (name === 'line' && (percent !== null || /^-?\d+$/.test(value))) {
        cue.snapToLines = percent === null
        cue.line = percent ?? Number(value)
        if (anchor === 'start' || anchor === 'center' || anchor === 'end') {
          cue.lineAlign = anchor
        }
      }
      else if (name === 'position' && percent !== null) {
        cue.position = percent
        if (anchor === 'line-left' || anchor === 'center' || anchor === 'line-right' || anchor === 'auto') {
          cue.positionAlign = anchor
        }
      }
      else {
        continue
      }
      applied.add(name)
    }
    catch {
      // Retain the raw settings for hosts with broader layout support.
    }
  }
  return cue
}

/** Cue times are in the original track clock. Cache the exact membership
 * interval so a paused or unchanged frame allocates no new layout input. */
export default class TextSubtitleBuffer {
  private cues: TextSubtitleCue[] = []
  private visible: readonly TextSubtitleCue[] = []
  private from = Infinity
  private until = -Infinity
  private ahead = 0
  private history = 0

  reset() {
    this.cues = []
    this.visible = []
    this.from = Infinity
  }

  append(start: bigint, duration: bigint, text: string, webvtt: boolean, position: bigint, settings?: string, identifier?: string) {
    if (duration <= 0n) {
      return
    }
    if (this.cues.length >= 64 && this.cues.length % 64 === 0) {
      this.cues = this.cues.filter((cue) => cue.end > Number(position) - 60000)
    }
    const event: TextSubtitleCue = { start: Number(start), end: Number(start + duration), text, webvtt }
    if (webvtt) {
      if (settings) {
        event.settings = settings
      }
      if (identifier) {
        event.identifier = identifier
      }
      const cue = makeCue(event)
      if (cue) {
        event.cue = cue
      }
    }
    this.cues.push(event)
    this.from = Infinity
  }

  read(time: number, ahead = 0, history = 0): readonly TextSubtitleCue[] {
    if (!Number.isFinite(ahead) || ahead < 0) {
      ahead = 0
    }
    if (!Number.isFinite(history) || history < 0) {
      history = 0
    }
    if (time >= this.from && time < this.until && ahead === this.ahead && history === this.history) {
      return this.visible
    }
    this.ahead = ahead
    this.history = history
    this.from = -Infinity
    this.until = Infinity
    const active: TextSubtitleCue[] = []
    for (const cue of this.cues) {
      // History includes its outer boundary. For a live cue the unshifted
      // end remains exclusive, even at an exact frame boundary.
      const expiration = history ? cue.end + history + Number.EPSILON * (Math.abs(cue.end + history) || 1) : cue.end
      if (time >= expiration) {
        this.from = Math.max(this.from, expiration)
      }
      else if (time < cue.start - ahead) {
        this.until = Math.min(this.until, cue.start - ahead)
      }
      else {
        this.from = Math.max(this.from, cue.start - ahead)
        this.until = Math.min(this.until, expiration)
        active.push(cue)
      }
    }
    if (active.length !== this.visible.length || active.some((cue, i) => cue !== this.visible[i])) {
      this.visible = active
    }
    return this.visible
  }
}
