interface CueFrame {
  stream: number
  seconds: number
  cluster: bigint
  payload: bigint
  block: bigint
  group?: bigint
  data: Uint8Array
}

// Equal timestamps can identify different frames, even in one Cluster.
// Retain the source coordinates alongside each independently decodable frame.
export class CuePackets {
  private frames: CueFrame[] = []

  public remember(frame: CueFrame, flags: number, codecState: boolean) {
    // A SimpleBlock carries its keyframe bit. For a BlockGroup the demuxer
    // checks references first. Both forms can carry invisible decoder input.
    const simple = frame.group == null
    if (codecState || (flags & (simple ? 0x78 : 0xf8)) || (simple && !(flags & 0x80))
      || !frame.data.length || frame.data.length > 512 * 1024) {
      return
    }
    const prior = this.frames.findIndex((entry) => entry.block === frame.block)
    if (prior >= 0) {
      this.frames.splice(prior, 1)
    }
    if (this.frames.length === 16) {
      this.frames.shift()
    }
    this.frames.push({ ...frame, data: new Uint8Array(frame.data) })
  }

  public find(stream: number, seconds: number, cluster: bigint, relative?: number) {
    if (relative != null && (!Number.isSafeInteger(relative) || relative < 0)) {
      return
    }
    const match = this.frames.find((entry) => {
      if (entry.stream !== stream || entry.seconds !== seconds || entry.cluster !== cluster) {
        return false
      }
      if (relative == null) {
        return true
      }
      const position = entry.payload + BigInt(relative)
      return position === entry.block || position === entry.group
    })
    return match?.data.slice()
  }
}
