type Descriptor = { tag: number, buffer?: Uint8Array }

/** Private data is not unique to captions. Both ARIB descriptors must agree. */
export function aribCaptionProfile(streamType: number, descriptors: readonly Descriptor[]) {
  if (streamType !== 0x06) {
    return
  }
  let component = -1
  let tag = -1
  for (const descriptor of descriptors) {
    const data = descriptor.buffer
    if (descriptor.tag === 0x52 && data?.length) {
      tag = data[0]
    }
    if (descriptor.tag === 0xfd && data && data.length >= 2) {
      component = data[0] * 256 + data[1]
    }
  }
  if (component === 0x0008 && tag >= 0x30 && tag <= 0x37) {
    return 0
  }
  if (component === 0x0012 && tag === 0x87) {
    return 1
  }
}

export type CaptionLanguage = { tag: number, language: string }
type Timing = { pts: bigint, dts: bigint, pos: bigint }
type CaptionGroup = Timing & { data: Uint8Array, tag: number, languages?: CaptionLanguage[] }
type PartialGroup = Timing & { parts: Uint8Array[], last: number, bytes: number }

function checksum(data: Uint8Array) {
  let crc = 0
  for (const byte of data) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc << 1 ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff
    }
  }
  return crc
}

function management(data: Uint8Array) {
  let at = data[0] >> 6 === 2 ? 6 : 1
  const count = data[at++]
  if (!count || count > 8) {
    return
  }
  const languages: CaptionLanguage[] = []
  for (let i = 0; i < count; i++) {
    const tag = data[at] >> 5
    const mode = data[at++] & 15
    if (mode >= 12 && mode <= 14) {
      at++
    }
    if (at + 4 > data.length || languages.some((item) => item.tag === tag)) {
      return
    }
    const language = String.fromCharCode(data[at], data[at + 1], data[at + 2]).toLowerCase()
    if (!/^[a-z]{3}$/.test(language)) {
      return
    }
    languages.push({ tag, language })
    at += 4
  }
  if (at + 3 > data.length || at + 3 + data[at] * 65536 + data[at + 1] * 256 + data[at + 2] !== data.length) {
    return
  }
  return languages
}

/** STD-B24 independent PES. Links can span packets and languages can
 * interleave. Retain the first link's presentation clock and file offset.
 * The decoder receives the original checksummed data groups without the
 * independent PES header, consecutive links in transmission order. */
export class AribCaptionAssembler {
  private partial = new Map<number, PartialGroup>()
  private bytes = 0

  clear() {
    this.partial.clear()
    this.bytes = 0
  }

  private discard(id: number) {
    this.bytes -= this.partial.get(id)?.bytes ?? 0
    this.partial.delete(id)
  }

  read(payload: Uint8Array, timing: Timing): CaptionGroup[] {
    const groups: CaptionGroup[] = []
    if (payload[0] !== 0x80 || payload[1] !== 0xff || payload.length < 3) {
      return groups
    }
    let at = 3 + (payload[2] & 15)
    while (at + 7 <= payload.length) {
      const id = payload[at]
      const tag = ((id >> 2) & 31) - 1
      const link = payload[at + 1]
      const last = payload[at + 2]
      const size = payload[at + 3] * 256 + payload[at + 4]
      const end = at + size + 7
      const part = payload.subarray(at, end)
      at = end
      if (tag > 7 || !size || end > payload.length || link > last || checksum(part)) {
        this.discard(id)
        continue
      }
      if (!link) {
        this.discard(id)
      }
      let data = part
      let body = part.subarray(5, -2)
      let { pts, dts, pos } = timing
      if (last) {
        const group: PartialGroup = link ? this.partial.get(id)
          : { parts: [], last, bytes: 0, pts, dts, pos }
        if (!group || group.parts.length !== link || last !== group.last || this.bytes + part.length > 1024 * 1024) {
          this.discard(id)
          continue
        }
        this.partial.set(id, group)
        group.parts.push(part.slice())
        group.bytes += part.length
        this.bytes += part.length
        if (link !== last) {
          continue
        }
        this.discard(id)
        pts = group.pts
        dts = group.dts
        pos = group.pos
        data = new Uint8Array(group.bytes)
        body = new Uint8Array(group.bytes - 7 * group.parts.length)
        let offset = 0
        for (let i = 0; i < group.parts.length; i++) {
          const bytes = group.parts[i]
          data.set(bytes, offset)
          body.set(bytes.subarray(5, -2), offset - 7 * i)
          offset += bytes.length
        }
      }
      if (tag === -1) {
        const languages = management(body)
        if (languages) {
          groups.push({ data, tag, pts, dts, pos, languages })
        }
      }
      else {
        groups.push({ data, tag, pts, dts, pos })
      }
    }
    return groups
  }
}
