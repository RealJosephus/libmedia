export type BitmapSubtitleType = 'pgs' | 'vobsub' | 'dvb' | 'xsub' | 'arib' | 'teletext'

export type DocumentSubtitleType = 'ttml' | 'tx3g'

export interface BitmapSubtitlePacket {
  time: number
  duration: number
  data: Uint8Array
  offset?: number
}

/**
 * Single-consumer handoff for host bitmap and document decoders. The demuxer recycles
 * packet storage immediately, so none of its views may escape the callback.
 */
let nextGeneration = 0

export default class BitmapSubtitleBuffer {
  private format: BitmapSubtitleType | DocumentSubtitleType
  private header = new Uint8Array(0)
  private generation = 0
  private packets: BitmapSubtitlePacket[] = []
  private bytes = 0
  private ended = false
  private reported = false
  private invalid = false
  private invalidHeader = false
  private presented = false
  private preroll = false

  open(format: BitmapSubtitleType | DocumentSubtitleType, header?: Uint8Array) {
    this.format = format
    this.header = new Uint8Array(0)
    if (header && header.length <= 1024 * 1024) {
      this.header = new Uint8Array(header)
    }
    this.invalidHeader = !!header && header.length !== this.header.length
    this.reset()
  }

  reset() {
    this.generation = ++nextGeneration
    this.bytes = 0
    this.packets = []
    this.ended = false
    this.reported = false
    this.invalid = this.invalidHeader
    this.presented = this.preroll = false
  }

  canPull() {
    return !this.ended && !this.invalid && this.bytes < 8 * 1024 * 1024 && this.packets.length < 128
  }

  draining() {
    return this.preroll && this.canPull()
  }

  append(pts: bigint, duration: bigint, data: Uint8Array, buffered = false, offset = 0) {
    const time = Number(pts)
    const limit = this.format === 'ttml' ? 16 * 1024 * 1024 : 4 * 1024 * 1024
    if (!data.length || data.length > limit || !Number.isSafeInteger(time) || !Number.isSafeInteger(offset)
      || (duration > 0n && !Number.isSafeInteger(Number(duration)))) {
      this.invalid = true
      return
    }
    this.bytes += data.length
    this.preroll = !this.presented && buffered
    this.packets.push({ time, duration: duration > 0n ? Number(duration) : 0, data: new Uint8Array(data), ...offset ? { offset } : {} })
  }

  finish(failed = false) {
    this.ended = true
    this.preroll = false
    this.invalid ||= failed
  }

  read(generation: number) {
    const fresh = this.generation !== generation
    // Hide the previous generation immediately. Coalesce the new history
    // until the queue drains, handing off bounded chunks for long epochs.
    if (!fresh && this.draining()) {
      return null
    }
    if (!fresh && !this.packets.length && (this.reported || !(this.ended || this.invalid))) {
      return null
    }
    const packets = this.packets
    this.packets = []
    this.bytes = 0
    this.reported = this.ended || this.invalid
    if (packets.length && !this.preroll) {
      this.presented = true
    }
    return {
      generation: this.generation, format: this.format, packets, ended: this.ended, invalid: this.invalid,
      preroll: this.preroll,
      header: fresh ? this.header.slice() : undefined
    }
  }
}
