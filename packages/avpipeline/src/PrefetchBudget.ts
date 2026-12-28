/** Limit speculative reads while allowing the active decoders to drain the demuxer. */
export default class PrefetchBudget {
  private nextSample = -Infinity
  private heapPressure = false
  private packetPressure = false
  private readonly maximum: number
  private readonly packetLimit: number

  constructor(maximum: number) {
    this.maximum = maximum
    this.packetLimit = Math.min(64 * 1024 * 1024, maximum / 16)
  }

  shouldWait(now: number, requested: boolean, readHeap: () => number | undefined, readPackets: () => number) {
    if (requested) {
      return false
    }
    if (now >= this.nextSample) {
      const used = readHeap()
      if (used !== undefined) {
        this.heapPressure = used >= this.maximum * (this.heapPressure ? 0.65 : 0.8)
      }
      this.packetPressure = readPackets() >= this.packetLimit * (this.packetPressure ? 0.5 : 1)
      this.nextSample = now + 100
    }
    return this.heapPressure || this.packetPressure
  }
}
