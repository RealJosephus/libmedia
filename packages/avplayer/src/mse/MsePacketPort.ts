interface PacketPort {
  request<T>(method: string): Promise<T>
  destroy(): void
}

/** Stop outstanding demux reads before closing the port that owns their replies. */
export default class MsePacketPort<T> {
  private readonly port: PacketPort
  private readonly end: T
  private pending = 0
  private stopped = false

  constructor(port: PacketPort, end: T) {
    this.port = port
    this.end = end
  }

  async read(): Promise<T> {
    if (this.stopped) {
      return this.end
    }
    this.pending++
    try {
      return await this.port.request<T>('pull')
    }
    finally {
      this.pending--
    }
  }

  async stop() {
    this.stopped = true
    if (this.pending) {
      await this.port.request('cancelPull')
    }
  }

  destroy() {
    this.port.destroy()
  }
}
