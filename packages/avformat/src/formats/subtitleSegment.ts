import type { AVIFormatContext } from '../AVFormatContext'

type Clock = ReturnType<NonNullable<AVIFormatContext['subtitleSegmentAt']>>

/** Use a physical resource boundary as a line ending. A valid final cue
 * without LF must never absorb the WEBVTT header of the following segment. */
export async function subtitleLine(context: AVIFormatContext, atEnd: () => boolean) {
  const reader = context.ioReader
  if (!context.subtitleSegmentAt) {
    return reader.readLine()
  }
  if (!reader.remainingLength()) {
    await reader.flush(1)
  }
  const segment = context.subtitleSegmentAt(reader.getPos())
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  while (true) {
    if (!reader.remainingLength()) {
      try {
        await reader.flush(1)
      }
      catch (error) {
        if (atEnd() && bytes > 0) {
          return text + decoder.decode()
        }
        throw error
      }
    }
    const limit = segment?.until != null ? Math.min(reader.remainingLength(), Number(segment.until - reader.getPos())) : reader.remainingLength()
    if (limit <= 0) {
      return text + decoder.decode()
    }
    const buffer = reader.getBuffer()
    const at = reader.getPointer()
    let count = 0
    while (count < limit && buffer[at + count] !== 10 && buffer[at + count] !== 13) {
      count++
    }
    bytes += count
    if (bytes > 4 * 1024 * 1024) {
      throw Error('Oversized subtitle line')
    }
    if (count) {
      text += decoder.decode(await reader.readBuffer(count), { stream: true })
    }
    if (count < limit) {
      const cr = await reader.readUint8() === 13
      if (cr) {
        // CR and LF may have arrived in separate network reads.
        try {
          if (await reader.peekUint8() === 10 && (segment?.until == null || reader.getPos() < segment.until)) {
            await reader.skip(1)
          }
        }
        catch (error) {
          if (!atEnd()) {
            throw error
          }
        }
      }
      return text + decoder.decode()
    }
  }
}

/** Some HLS presentations restart their MPEG clock at a discontinuity.
 * Keep an already absolute mapping intact, including overlapping cues. */
export function discontinuityOffset(segment: Clock, start: bigint, end: bigint) {
  if (!segment?.discontinuityMs || end > segment.startMs && start < segment.endMs) {
    return 0n
  }
  const correction = BigInt(segment.discontinuityMs)
  return end + correction > segment.startMs && start + correction < segment.endMs ? correction : 0n
}

/** A complete display can be repeated in two adjacent segments. The
 * previous display alone is insufficient when several voices overlap. */
export class SubtitleOverlap {
  private segment?: string
  private previous = new Set<string>()
  private current = new Set<string>()
  private size = 0

  repeated(segment: Clock, start: bigint, end: bigint, text: string, settings?: string, identifier?: string) {
    if (!segment) {
      return false
    }
    if (segment.id !== this.segment) {
      this.previous = this.current
      this.current = new Set()
      this.segment = segment.id
      this.size = 0
    }
    const key = JSON.stringify([Number(start), Number(end), text, settings, identifier])
    if (end > segment.endMs && this.size + key.length <= 2 * 1024 * 1024 && this.current.size < 8192) {
      this.current.add(key)
      this.size += key.length
    }
    return this.previous.has(key)
  }
}
