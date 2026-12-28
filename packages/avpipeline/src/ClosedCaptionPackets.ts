/** The transport boundary returns ATSC cc_data triples. Keep field/channel
 * selection and DTVCC reassembly downstream, in presentation order. */
export type CaptionEncoding = 'h264' | 'hevc' | 'vvc' | 'mpeg2' | 'av1' | 'quicktime' | 'cc_data'

const ga94 = 0x47413934
const limit = 64 * 1024
const read32 = (data: Uint8Array, i: number) =>
  data[i] * 0x1000000 + (data[i + 1] << 16) + (data[i + 2] << 8) + data[i + 3]

function triples(data: Uint8Array, start: number, end: number, out: number[]) {
  if (end > data.length || (end - start) % 3 || end - start + out.length > limit) {
    return
  }
  for (let i = start; i < end; i += 3) {
    // Invalid digital units terminate an incomplete DTVCC packet. Preserve
    // them as well as line-21 padding (which terminates control repeats).
    out.push(0xf8 | (data[i] & 7), data[i + 1], data[i + 2])
  }
}

function atsc(data: Uint8Array, offset: number, out: number[]) {
  if (offset + 2 > data.length || !(data[offset] & 64)) {
    return
  }
  const count = data[offset] & 31
  const end = offset + 2 + count * 3
  if (end >= data.length || data[end] !== 255) {
    return
  }
  for (let i = offset + 2; i < end; i += 3) {
    if ((data[i] & 0xf8) !== 0xf8) {
      return
    }
  }
  triples(data, offset + 2, end, out)
}

function registered(data: Uint8Array, out: number[]) {
  // ITU-T T.35, United States. The DirecTV provider uses a data-length
  // octet instead of the four-byte ATSC user identifier.
  if (data[0] !== 0xb5 || data[1] !== 0) {
    return
  }
  if (data[2] === 0x31 && read32(data, 3) === ga94 && data[7] === 3) {
    atsc(data, 8, out)
  }
  if (data[2] === 0x2f && data[3] === 3 && data[4] <= data.length - 5) {
    atsc(data.subarray(0, 5 + data[4]), 5, out)
  }
}

function sei(nal: Uint8Array, out: number[]) {
  // Remove emulation prevention only inside an SEI NAL. Never scan or
  // copy VCL payloads into a subtitle buffer.
  if (nal.length > 1024 * 1024) {
    return
  }
  let rbsp = nal
  if (nal.indexOf(3) >= 0) {
    const bytes = new Uint8Array(nal.length)
    let written = 0
    for (let i = 0; i < nal.length; i++) {
      if (i >= 2 && !nal[i - 2] && !nal[i - 1] && nal[i] === 3 && nal[i + 1] <= 3) {
        continue
      }
      bytes[written++] = nal[i]
    }
    rbsp = bytes.subarray(0, written)
  }
  let at = 0
  while (at + 2 <= rbsp.length) {
    let type = 0, size = 0
    while (rbsp[at] === 255) {
      type += 255; at++
    }
    if (at >= rbsp.length) {
      break
    }
    type += rbsp[at++]
    while (rbsp[at] === 255) {
      size += 255; at++
    }
    if (at >= rbsp.length) {
      break
    }
    size += rbsp[at++]
    if (size > rbsp.length - at) {
      break
    }
    if (type === 4) {
      registered(rbsp.subarray(at, at + size), out)
    }
    at += size
  }
}

function nalUnits(data: Uint8Array, encoding: CaptionEncoding, length: number, out: number[]) {
  const consume = (start: number, end: number) => {
    if (start >= end) {
      return
    }
    if (encoding === 'mpeg2') {
      if (data[start] === 0xb2 && start + 6 < end && read32(data, start + 1) === ga94 && data[start + 5] === 3) {
        atsc(data.subarray(start, end), 6, out)
      }
    }
    else if (encoding === 'h264') {
      if ((data[start] & 0x9f) === 6) {
        sei(data.subarray(start + 1, end), out)
      }
    }
    else if (start + 2 < end && !(data[start] & 0x80) && (data[start + 1] & 7)) {
      const type = encoding === 'hevc' ? data[start] >> 1 : data[start + 1] >> 3
      if (encoding === 'hevc' ? type === 39 || type === 40 : type === 23 || type === 24) {
        sei(data.subarray(start + 2, end), out)
      }
    }
  }
  if (length) {
    if (length < 1 || length > 4) {
      return
    }
    let at = 0
    while (at + length <= data.length) {
      let size = 0
      for (let i = 0; i < length; i++) {
        size = size * 256 + data[at++]
      }
      if (!size || size > data.length - at) {
        break
      }
      consume(at, at + size)
      at += size
    }
    return
  }
  let start = -1
  for (let at = data.indexOf(1, 2); at >= 2; at = data.indexOf(1, at + 1)) {
    if (data[at - 1] || data[at - 2]) {
      continue
    }
    if (start >= 0) {
      consume(start, at - 2)
    }
    start = at + 1
  }
  if (start >= 0) {
    consume(start, data.length)
  }
}

function av1(data: Uint8Array, out: number[]) {
  let at = 0
  const leb = (end: number) => {
    let n = 0, shift = 0
    while (at < end && shift < 56) {
      const byte = data[at++]
      n += (byte & 127) * 2 ** shift
      if (byte < 128) {
        return n
      }
      shift += 7
    }
    return -1
  }
  while (at < data.length) {
    const header = data[at++]
    if (header & 0x81) {
      return
    }
    if (header & 4) {
      at++
    }
    const size = header & 2 ? leb(data.length) : data.length - at
    if (size < 0 || size > data.length - at) {
      return
    }
    const end = at + size
    if ((header >> 3) === 5 && leb(end) === 4) {
      registered(data.subarray(at, end), out)
    }
    at = end
  }
}

function cdp(data: Uint8Array, out: number[]) {
  // SMPTE ST 334-2 CDP, including the optional timecode, sequence footer
  // and checksum. A damaged CDP cannot contribute a partial packet.
  if (data.length < 13 || data[0] !== 0x96 || data[1] !== 0x69 || data[2] !== data.length || !(data[4] & 64)) {
    return
  }
  const footer = data.length - 4
  if (data[footer] !== 0x74 || data[footer + 1] !== data[5] || data[footer + 2] !== data[6]) {
    return
  }
  if (data.reduce((sum, byte) => sum + byte, 0) & 255) {
    return
  }
  const offset = data[4] & 128 ? 12 : 7
  if (data[offset] !== 0x72 || (data[offset + 1] & 224) !== 224) {
    return
  }
  const end = offset + 2 + 3 * (data[offset + 1] & 31)
  if (end <= footer) {
    triples(data, offset + 2, end, out)
  }
}

function quickTime(data: Uint8Array, out: number[]) {
  let at = 0
  while (at + 8 <= data.length) {
    const size = read32(data, at) || data.length - at
    if (size < 8 || size > data.length - at) {
      return
    }
    const tag = read32(data, at + 4)
    if (tag === 0x63646174 || tag === 0x63647432) {
      // cdat and cdt2 are field-1 and field-2 line-21 pairs, respectively.
      if (!(size & 1)) {
        const field = tag === 0x63646174 ? 0xfc : 0xfd
        for (let i = at + 8; i < at + size && out.length + 3 <= limit; i += 2) {
          out.push(field, data[i], data[i + 1])
        }
      }
    }
    else if (tag === 0x63636470) {
      cdp(data.subarray(at + 8, at + size), out)
    }
    at += size
  }
}

export function extractClosedCaptions(data: Uint8Array, encoding: CaptionEncoding, length = 0) {
  const out: number[] = []
  if (encoding === 'quicktime') {
    quickTime(data, out)
  }
  else if (encoding === 'cc_data') {
    triples(data, 0, data.length, out)
  }
  else if (encoding === 'av1') {
    av1(data, out)
  }
  else {
    nalUnits(data, encoding, length, out)
  }
  if (out.length) {
    return new Uint8Array(out)
  }
}

export type ClosedCaptionSample = { source: number, time: number, data: Uint8Array }

/** Video is delivered in decode order. A reference picture may carry the
 * last continuation of a DTVCC packet before a B-picture supplies its start. */
export class CaptionOrder {
  private pending: ClosedCaptionSample[] = []

  push(sample: ClosedCaptionSample | undefined, dts: number) {
    if (sample) {
      let i = this.pending.length
      while (i && this.pending[i - 1].time > sample.time) {
        i--
      }
      this.pending.splice(i, 0, sample)
    }
    const ready: ClosedCaptionSample[] = []
    while (this.pending.length && (this.pending[0].time <= dts || this.pending.length > 32)) {
      ready.push(this.pending.shift())
    }
    return ready
  }

  flush() {
    return this.pending.splice(0)
  }
}

/** A contiguous interval of demuxed video, containing captions only.
 * Samples are copied out of packet memory once. No media bytes or packet
 * references survive a seek. A partially read lookback covers only its
 * last known decode clock, never an unseen part of the target GOP. */
export class CaptionReplay {
  private frames: ClosedCaptionSample[] = []
  private head = 0
  private bytes = 0
  private from = Infinity
  private until = -Infinity
  private skip = -Infinity

  advance(dts: number) {
    if (Number.isSafeInteger(dts) && dts > this.skip) {
      this.from = Math.min(this.from, dts)
      this.until = Math.max(this.until, dts)
    }
  }

  append(batch: ClosedCaptionSample[]) {
    const ready = this.skip === -Infinity ? batch : batch.filter((frame) => frame.time > this.skip)
    for (const frame of ready) {
      this.frames.push(frame)
      this.bytes += frame.data.length
      while (this.frames.length - this.head > 16384 || this.bytes > 2 * 1024 * 1024) {
        const old = this.frames[this.head++]
        this.bytes -= old.data.length
        this.from = Math.max(this.from, old.time + 1)
      }
    }
    if (this.head > 256 && (this.head * 2 > this.frames.length || this.head > 2048)) {
      this.frames = this.frames.slice(this.head)
      this.head = 0
    }
    return ready
  }

  covers(target: number) {
    return target >= this.from && target <= this.until
  }

  restore(target: number) {
    this.skip = this.until = Math.min(this.until, target)
    this.frames = this.frames.slice(this.head)
      .filter((sample) => sample.time <= this.skip)
      .sort((a, b) => a.time - b.time)
    this.head = 0
    this.bytes = this.frames.reduce((bytes, frame) => bytes + frame.data.length, 0)
    return this.frames.slice()
  }
}
