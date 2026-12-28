export interface CaptionPacket {
  pos: bigint
  pid: number
  payloadUnitStartIndicator: number
  continuityCounter: number
  payload: Uint8Array
  discontinuity: boolean
}

type Source = { seek: (pos: bigint) => Promise<unknown>, readBuffer: (length: number) => Promise<Uint8Array> }

/** Retain transport packets only for the selected subtitle PIDs. A byte
 * range is reusable only when every packet in it has been inspected. */
export class CaptionWindow {
  private size: number
  private pids: Set<number>
  private begin = -1n
  private end = -1n
  private packets: CaptionPacket[] = []
  private head = 0

  constructor(size: number, pids: Set<number>) {
    this.size = size
    this.pids = pids
  }

  private advance(pos: bigint) {
    if (pos >= this.begin && pos < this.end) {
      return false
    }
    if (pos !== this.end) {
      this.begin = pos
      this.packets.length = 0
      this.head = 0
    }
    this.end = pos + BigInt(this.size)
    return true
  }

  private add(packet: CaptionPacket) {
    if (this.packets.length - this.head >= 8192) {
      this.begin = this.packets[this.head++].pos + BigInt(this.size)
      if (this.head >= 1024) {
        this.packets.splice(0, this.head)
        this.head = 0
      }
    }
    this.packets.push(packet)
  }

  observe(packet: Omit<CaptionPacket, 'discontinuity'>, discontinuity: boolean) {
    if (!this.advance(packet.pos) || !this.pids.has(packet.pid) || !packet.payload?.length) {
      return
    }
    this.add({
      pid: packet.pid, pos: packet.pos, payload: packet.payload.slice(), discontinuity,
      payloadUnitStartIndicator: packet.payloadUnitStartIndicator, continuityCounter: packet.continuityCounter
    })
  }

  private scan(block: Uint8Array, offset: bigint) {
    const prefix = this.size === 192 ? 4 : 0
    for (let at = 0; at + this.size <= block.length; at += this.size) {
      const pos = offset + BigInt(at)
      if (!this.advance(pos)) {
        continue
      }
      const start = at + prefix
      const pid = ((block[start + 1] & 31) << 8) | block[start + 2]
      const flags = block[start + 3]
      if (block[start] !== 0x47 || block[start + 1] & 0x80 || flags & 0xc0 || !(flags & 16) || !this.pids.has(pid)) {
        continue
      }
      const extension = flags & 32 ? 1 + block[start + 4] : 0
      if (extension >= 184) {
        continue
      }
      this.add({
        pos, pid, payload: block.slice(start + 4 + extension, start + 188),
        payloadUnitStartIndicator: (block[start + 1] >> 6) & 1, continuityCounter: flags & 15,
        discontinuity: extension > 1 && !!(block[start + 5] & 0x80)
      })
    }
  }

  /** Scan the preceding 16 MiB at most, in packet-aligned chunks. The last
   * read ends at the original seek point even for M2TS and 204-byte FEC. */
  async before(source: Source, first: bigint, target: bigint): Promise<CaptionPacket[]> {
    if (target <= first) {
      return []
    }
    const size = BigInt(this.size)
    const count = (target - first) / size
    const limit = BigInt(Math.floor(16 * 1024 * 1024 / this.size))
    const start = target - (count > limit ? limit : count) * size
    if (start < this.begin || this.end < target || (start - this.begin) % size !== 0n) {
      // Extend an uninterrupted prefix without downloading it again.
      let offset = start >= this.begin && this.end <= target && this.end > start
        && (target - this.end) % size === 0n ? this.end : start
      if (offset === start) {
        this.end = -1n
      }
      try {
        await source.seek(offset)
        while (offset < target) {
          const length = Math.min(Number(target - offset), 2048 * this.size)
          const block = await source.readBuffer(length)
          if (block.length !== length) {
            throw Error('Incomplete subtitle transport range')
          }
          this.scan(block, offset)
          offset += BigInt(length)
        }
      }
      finally {
        if (offset !== target) {
          await source.seek(target)
        }
      }
    }
    return this.packets.slice(this.head).filter((packet) => packet.pos >= start && packet.pos < target)
  }
}
