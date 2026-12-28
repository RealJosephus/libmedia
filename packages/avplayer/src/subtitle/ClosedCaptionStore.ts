export type CaptionService = {
  source: number
  format: 'cea608' | 'cea708'
  number: number
  language?: string
  title?: string
  wide?: boolean
  easyReader?: boolean
}

export type CaptionFrame = { source: number, time: number, data: Uint8Array }
type Entry = { time: number, data: Uint8Array }
type DigitalPacket = { time: number, bytes: Uint8Array, offset: number, sequence: number }
type Input = {
  channel: number[]
  text: boolean[]
  xds: boolean
  packet?: DigitalPacket
  sequence?: number
}

// Each slot owns a private cursor. Passing a typed array to the renderer
// can detach it, so copy at the boundary and share immutable history here.
let generation = 0x100000000
export class CaptionHistory {
  readonly service: CaptionService
  private entries: Entry[] = []
  private head = 0
  private offset = 0
  private bytes = 0
  private revision = 0

  constructor(service: CaptionService) {
    this.service = service
  }

  clear() {
    this.entries.length = 0
    this.head = this.offset = this.bytes = 0
    this.revision++
  }

  append(time: number, data: Uint8Array) {
    this.entries.push({ time, data })
    this.bytes += data.length
    while (this.entries.length - this.offset > 8192 || this.bytes > 1024 * 1024) {
      this.bytes -= this.entries[this.offset++].data.length
      this.head++
    }
    if (this.offset > 256 && (this.offset * 2 > this.entries.length || this.offset > 1024)) {
      this.entries = this.entries.slice(this.offset)
      this.offset = 0
    }
  }

  cursor() {
    let revision = -1, index = 0, current = 0
    return (version: number) => {
      if (revision !== this.revision || index < this.head) {
        revision = this.revision
        current = ++generation
      }
      const fresh = current !== version
      if (fresh) {
        index = this.head
      }
      const from = index - this.head + this.offset
      if (!fresh && from === this.entries.length) {
        return null
      }
      const { format, number, wide, language } = this.service
      const packets = this.entries.slice(from, from + 128)
        .map((item) => ({ time: item.time, data: item.data.slice(), duration: 0 }))
      index += packets.length
      return {
        generation: current, format, language, packets, invalid: false, ended: false,
        preroll: from + packets.length < this.entries.length,
        header: fresh ? Uint8Array.of(number, wide === false ? 0 : 1) : undefined
      }
    }
  }
}

function odd(byte: number) {
  byte ^= byte >> 4
  byte ^= byte >> 2
  return (byte ^ (byte >> 1)) & 1
}

function blocks(data: Uint8Array) {
  const result: { service: number, commands: Uint8Array }[] = []
  for (let at = 0; at < data.length;) {
    const header = data[at++]
    let service = header >>> 5
    const length = header & 31
    if (!header) {
      continue
    }
    if (!length || !service) {
      return
    }
    if (service === 7) {
      if (at >= data.length) {
        return
      }
      service = data[at++] & 63
      if (service < 7) {
        return
      }
    }
    if (at + length > data.length) {
      return
    }
    result.push({ service, commands: data.slice(at, at + length) })
    at += length
  }
  return result
}

/** Field routing and DTVCC transport are stateful even when neither slot
 * is selected. Keep one receiver per physical input, not one per slot. */
export default class ClosedCaptionStore {
  private inputs = new Map<number, Input>()
  readonly tracks = new Map<string, CaptionHistory>()
  private changed: (track: CaptionHistory) => void

  constructor(changed: (track: CaptionHistory) => void) {
    this.changed = changed
  }

  reset() {
    this.inputs.clear()
    this.tracks.forEach((track) => track.clear())
  }

  declare(service: CaptionService) {
    const { source, number, format } = service
    if (!Number.isInteger(number) || number < 1 || number > (format === 'cea608' ? 4 : 63)) {
      return
    }
    const key = source + '/' + format + '/' + number
    let track = this.tracks.get(key)
    if (!track) {
      track = new CaptionHistory({ ...service })
      this.tracks.set(key, track)
      this.changed(track)
    }
    else if (service.language || service.title || service.wide !== undefined || service.easyReader !== undefined) {
      Object.assign(track.service, service)
    }
    return track
  }

  private lost(source: number, time: number, input: Input) {
    input.packet = undefined
    input.sequence = undefined
    for (const track of this.tracks.values()) {
      if (track.service.source === source && track.service.format === 'cea708') {
        track.append(time, Uint8Array.of(0x8f))
      }
    }
  }

  private digital(source: number, input: Input, time: number, start: boolean, a: number, b: number) {
    if (start) {
      const sequence = a >> 6
      if (input.packet || input.sequence !== undefined && ((input.sequence + 1) & 3) !== sequence) {
        this.lost(source, time, input)
      }
      const bytes = new Uint8Array(((a & 63) || 64) * 2 - 1)
      bytes[0] = b
      input.packet = { time, sequence, bytes, offset: 1 }
    }
    else if (input.packet) {
      const packet = input.packet
      packet.bytes[packet.offset++] = a
      packet.bytes[packet.offset++] = b
    }
    const packet = input.packet
    if (!packet || packet.offset !== packet.bytes.length) {
      return
    }
    input.packet = undefined
    const parsed = blocks(packet.bytes)
    if (!parsed) {
      this.lost(source, packet.time, input)
      return
    }
    input.sequence = packet.sequence
    for (const { service, commands } of parsed) {
      this.declare({ source, format: 'cea708', number: service }).append(packet.time, commands)
    }
  }

  push({ source, time, data }: CaptionFrame) {
    if (!Number.isSafeInteger(time) || data.length % 3 || data.length > 65536) {
      return
    }
    if (!this.inputs.has(source)) {
      this.inputs.set(source, { channel: [1, 3], text: [false, false], xds: false })
    }
    const input = this.inputs.get(source)
    const fields: number[][] = [[], []]
    for (let i = 0; i < data.length; i += 3) {
      const type = data[i] & 3, a = data[i + 1], b = data[i + 2]
      if (!(data[i] & 4)) {
        if (type >= 2 && input.packet) {
          this.lost(source, time, input)
        }
        continue
      }
      if (type >= 2) {
        this.digital(source, input, time, type === 3, a, b)
        continue
      }
      // Keep padding, parity failures and XDS boundaries for the line-21
      // decoder. Only valid caption data may advertise a new CC channel.
      fields[type].push(a, b)
      if (!odd(a) || !odd(b)) {
        continue
      }
      const first = a & 127, second = b & 127
      if (first < 16) {
        if (type && first) {
          input.xds = first !== 15
        }
        continue
      }
      if (first < 32) {
        if (second < 32) {
          continue
        }
        if (type) {
          input.xds = false
        }
        const command = ((first & 7) === 4 || (first & 7) === 5) && second < 48
        if (command) {
          if (second === 0x2a || second === 0x2b) {
            input.text[type] = true
          }
          else if ([0x20, 0x25, 0x26, 0x27, 0x29, 0x2f].includes(second)) {
            input.text[type] = false
          }
        }
        input.channel[type] = 1 + type * 2 + ((first >> 3) & 1)
      }
      if (!input.text[type] && !(type && input.xds)) {
        this.declare({ source, format: 'cea608', number: input.channel[type] })
      }
    }
    for (let field = 0; field < fields.length; field++) {
      if (!fields[field].length) {
        continue
      }
      const pairs = new Uint8Array(fields[field])
      for (let number = 1 + 2 * field; number <= 2 + 2 * field; number++) {
        this.tracks.get(source + '/cea608/' + number)?.append(time, pairs)
      }
    }
  }
}
