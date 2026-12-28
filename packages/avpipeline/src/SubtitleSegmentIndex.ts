import type { AVIFormatContext } from '@libmedia/avformat'

export type SubtitleSegment = ReturnType<NonNullable<AVIFormatContext['subtitleSegmentAt']>>

/** IOReader may already contain data from the next HTTP response. Bind
 * clocks to byte positions, never to the loader's latest read cursor. */
export default class SubtitleSegmentIndex {
  private segments: { from: bigint, info: SubtitleSegment }[] = []
  private offset = 0n

  reset(position: bigint) {
    this.segments = []
    this.offset = position
  }

  append(length: number, info: SubtitleSegment) {
    if (length <= 0) {
      return
    }
    const last = this.segments[this.segments.length - 1]
    if (info && info.id !== last?.info.id) {
      if (last) {
        last.info.until = this.offset
      }
      this.segments.push({ from: this.offset, info: { ...info } })
    }
    this.offset += BigInt(length)
    // Non-text renditions can consume packets without looking up their
    // segment clock. Retain the reader's lookahead but never a whole live session.
    while (this.segments.length > 2 && this.segments[1].from + 2n * 1024n * 1024n < this.offset) {
      this.segments.shift()
    }
  }

  at(position: bigint) {
    while (this.segments.length > 1 && this.segments[1].from <= position) {
      this.segments.shift()
    }
    const first = this.segments[0]
    return first && first.from <= position ? first.info : undefined
  }
}
