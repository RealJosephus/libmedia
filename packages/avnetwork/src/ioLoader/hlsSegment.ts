import type { Byterange, Segment } from '@libmedia/avprotocol/m3u8/types'

type Caption = { name?: string, language?: string }

/** Names are unique within a group. A language-only match is safe only
 * when neither variant has another rendition of the same language. */
export function subtitleRenditionIndex(origin: readonly Caption[], target: readonly Caption[], index: number) {
  const track = origin[index]
  if (!track) {
    return -1
  }
  if (origin === target) {
    return index
  }
  const exact = target.findIndex((item) => item.name === track.name && item.language === track.language)
  if (exact !== -1) {
    return exact
  }
  if (!track.language || origin.filter((item) => item.language === track.language).length !== 1) {
    return -1
  }
  const next = target.findIndex((item) => item.language === track.language)
  return next >= 0 && !target.some((item, i) => i !== next && item.language === track.language) ? next : -1
}

/** Preserve the clock across sliding live windows by anchoring a matching
 * media sequence. Discontinuities reset the local caption clock, not the
 * elapsed duration of the presentation. */
export class SubtitlePlaylistClock {
  private window?: readonly Segment[]
  private times = new Map<string, { startMs: number, endMs: number, discontinuityMs: number }>()

  read(segments: readonly Segment[], current: Segment) {
    if (!current) {
      return
    }
    if (this.window !== segments) {
      let start = 0, reset = 0
      const first = segments[0]
      const overlap = this.times.get(first.mediaSequenceExact)
      if (overlap) {
        start = overlap.startMs
        reset = overlap.discontinuityMs
      }
      else if (this.window?.length && BigInt(first.mediaSequenceExact)
        === BigInt(this.window[this.window.length - 1].mediaSequenceExact) + 1n) {
        const previous = this.times.get(this.window[this.window.length - 1].mediaSequenceExact)
        start = previous.endMs
        reset = previous.discontinuityMs
      }
      this.window = segments
      this.times.clear()
      for (const segment of segments) {
        if (segment.discontinuity) {
          reset = start
        }
        const end = start + (segment.duration || 0) * 1000
        this.times.set(segment.mediaSequenceExact, { startMs: Math.round(start), endMs: Math.round(end), discontinuityMs: Math.round(reset) })
        start = end
      }
    }
    const clock = this.times.get(current.mediaSequenceExact)
    if (!clock) {
      return
    }
    return { ...clock, offsetMs: 0, id: current.discontinuitySequence + '/' + current.mediaSequenceExact }
  }
}

export function segmentIV(iv: Uint8Array | undefined, sequence: string): ArrayBuffer {
  if (iv) {
    return new Uint8Array(iv).buffer
  }
  const buffer = new ArrayBuffer(16)
  const value = BigInt(sequence)
  if (value < 0n || value > 0xffffffffffffffffn) {
    throw new RangeError('HLS media sequence exceeds uint64')
  }
  new DataView(buffer).setBigUint64(8, value, false)
  return buffer
}

export function segmentRange(range?: Byterange) {
  if (!range) {
    return { from: 0, to: -1 }
  }
  const { offset, length } = range
  const end = offset + (length - 1)
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || !Number.isSafeInteger(end)) {
    throw new RangeError('Invalid HLS byte range')
  }
  return { from: offset, to: end }
}

export function initSectionId(segment: Segment) {
  const map = segment.map
  if (!map?.uri) {
    return null
  }
  return JSON.stringify([segment.discontinuitySequence, map.uri, map.byterange?.offset, map.byterange?.length,
    map.key?.uri, map.key?.method, map.key?.iv?.join(',')])
}
