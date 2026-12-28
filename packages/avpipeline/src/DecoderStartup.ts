/** Holds references to the original input until a hardware decoder produces its first frame. */
export class DecoderStartup<T> {
  private packets: T[] = []
  private bytes = 0
  private timer?: ReturnType<typeof setTimeout>
  private notify?: (value: null) => void
  private release: (packet: T) => void
  private timeout: () => void
  settled?: Promise<null>

  constructor(release: (packet: T) => void, timeout: () => void) {
    this.release = release
    this.timeout = timeout
  }

  get full() {
    return this.packets.length >= 32 || this.bytes >= 8 * 1024 * 1024
  }

  hold(packet: T, bytes: number) {
    this.packets.push(packet)
    this.bytes += bytes
    if (this.settled) {
      return
    }
    this.settled = new Promise((resolve) => {
      this.notify = resolve
    })
    this.timer = setTimeout(this.timeout, 1500)
  }

  take(): T[] {
    clearTimeout(this.timer)
    this.notify?.(null)
    this.notify = undefined
    this.settled = undefined
    this.bytes = 0
    const packets = this.packets
    this.packets = []
    return packets
  }

  clear() {
    for (const packet of this.take()) {
      this.release(packet)
    }
  }
}
