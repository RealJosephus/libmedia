interface PacketPort {
  request<T>(method: string): Promise<T>
}

/** A seek must retire an outstanding pull on its own ordered port before the demuxer moves. */
export default class SubtitlePacketReader {
  private pending = new Map<PacketPort, Promise<void>>()

  read<T>(port: PacketPort, consume: (packet: T) => void) {
    if (this.pending.has(port)) return
    const pending = port.request<T>('pull').then(consume).finally(() => this.pending.delete(port))
    this.pending.set(port, pending)
    return pending
  }

  async cancel(port: PacketPort) {
    const pending = this.pending.get(port)
    if (pending) await Promise.all([port.request('cancelPull'), pending])
  }
}
