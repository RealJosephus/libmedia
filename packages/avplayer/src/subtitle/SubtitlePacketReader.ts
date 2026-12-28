interface PacketPort {
  request<T>(method: string, params?: { bitmapBacklog: boolean }): Promise<T>
}

/** A seek must retire an outstanding pull on its own ordered port before the demuxer moves. */
export default class SubtitlePacketReader {
  private pending = new Map<PacketPort, Promise<void>>()

  read<T>(port: PacketPort, consume: (packet: T, buffered: boolean) => void, bitmapPosition?: () => bigint) {
    if (this.pending.has(port)) {
      return
    }
    const pending = port.request<T | { bufferedSubtitle: T, nextSubtitleTime?: bigint }>('pull', bitmapPosition ? { bitmapBacklog: true } : undefined)
      .then((reply) => {
        if (bitmapPosition && reply && typeof reply === 'object' && 'bufferedSubtitle' in reply) {
          consume(reply.bufferedSubtitle, reply.nextSubtitleTime == null || reply.nextSubtitleTime <= bitmapPosition())
        }
        else {
          consume(reply as T, false)
        }
      }).finally(() => this.pending.delete(port))
    this.pending.set(port, pending)
    return pending
  }

  async cancel(port: PacketPort) {
    const pending = this.pending.get(port)
    if (pending) {
      await Promise.all([port.request('cancelPull'), pending])
    }
  }
}
