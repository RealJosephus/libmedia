type Packet = { streamIndex: number, data: Uint8Array, sideData: { data: Uint8Array }[] }
type Entry<T> = { packet: T, start: bigint, duration: bigint, bytes: number }

function acquisition(data: Uint8Array, pgs: boolean) {
  if (pgs) {
    // Epoch starts and acquisition points both carry a full composition.
    return data[0] === 0x16 && !!(data[10] & 0xc0)
  }
  let at = data[0] === 0x20 ? 2 : 0
  while (at + 8 <= data.length && data[at] === 0x0f) {
    if (data[at + 1] === 0x10 && (data[at + 7] & 0x0c)) {
      return true
    }
    at += 6 + data[at + 4] * 256 + data[at + 5]
  }
  return false
}

/** Compressed packets only, shared by all subtitle streams on one media
 * cursor. A newly connected track can resume inside a long cue without
 * seeking the audio/video decoder or opening a second copy of the movie. */
export default class SubtitlePacketHistory<T extends Packet> {
  private packets: Entry<T>[] = []
  private bytes = 0
  private limit: number

  constructor(limit = 16 * 1024 * 1024) {
    this.limit = limit
  }

  clear() {
    this.packets = []
    this.bytes = 0
  }

  append(packet: T, start: bigint, duration: bigint) {
    const bytes = packet.sideData.reduce((sum, item) => sum + item.data.length, packet.data.length)
    this.packets.push({ packet, start, duration, bytes })
    this.bytes += bytes
    while (this.bytes > this.limit || this.packets.length > 8192) {
      this.bytes -= this.packets.shift()!.bytes
    }
  }

  replay(index: number, position: bigint, format: 'text' | 'pgs' | 'dvb' | 'vobsub' | 'arib' | 'teletext') {
    const entries = this.packets.filter((item) => item.packet.streamIndex === index)
    // Periodic management is not a screen reset. Earlier display updates
    // and downloaded character definitions can still be active.
    if (format === 'arib' || format === 'teletext') {
      return entries.map((item) => item.packet)
    }
    if (format === 'text') {
      return entries.filter((item) => item.start + item.duration > position).map((item) => item.packet)
    }
    let head = 0
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i]
      if (item.start > position) {
        break
      }
      if (format === 'vobsub' || acquisition(item.packet.data, format === 'pgs')) {
        head = i
      }
    }
    return entries.slice(head).map((item) => item.packet)
  }
}
