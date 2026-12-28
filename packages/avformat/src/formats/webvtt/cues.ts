function milliseconds(clock: string) {
  const match = /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{1,3})$/.exec(clock)
  if (!match) {
    return null
  }
  return BigInt(match[1] || 0) * 3600000n + BigInt(match[2]) * 60000n
    + BigInt(match[3]) * 1000n + BigInt(match[4].padEnd(3, '0'))
}

/** HLS maps a WebVTT-local clock to a wrapping 90 kHz MPEG transport
 * clock. On seek use the requested time instead of the previous segment. */
export function timestampOffset(header: string, reference?: bigint) {
  const line = /^X-TIMESTAMP-MAP\s*=\s*(.+)$/mi.exec(header)?.[1]
  if (!line) {
    return null
  }
  const local = /(?:^|,)\s*LOCAL\s*:\s*([^,\s]+)/i.exec(line)
  const ticks = /(?:^|,)\s*MPEGTS\s*:\s*(\d{1,10})\s*(?:$|,)/i.exec(line)
  if (!ticks || !local) {
    return null
  }
  const origin = milliseconds(local[1])
  if (origin === null) {
    return null
  }
  const wrap = 1n << 33n
  let value = BigInt(ticks[1])
  if (value >= wrap) {
    return null
  }
  if (reference !== undefined) {
    const difference = reference * 90n - value
    value += (difference + (difference < 0n ? -(wrap / 2n) : wrap / 2n)) / wrap * wrap
  }
  return value / 90n - origin
}

export function mapInlineTimes(text: string, offset: bigint) {
  if (!offset) {
    return text
  }
  return text.replace(/<((?:\d{2,}:)?\d{2}:\d{2}\.\d{1,3})>/g, (original, clock) => {
    const stamp = milliseconds(clock)
    if (stamp === null) {
      return original
    }
    const mapped = stamp + offset
    if (mapped < 0n) {
      return ''
    }
    const hours = String(mapped / 3600000n).padStart(2, '0')
    const minutes = String(mapped / 60000n % 60n).padStart(2, '0')
    const seconds = String(mapped / 1000n % 60n).padStart(2, '0')
    return '<' + hours + ':' + minutes + ':' + seconds + '.' + String(mapped % 1000n).padStart(3, '0') + '>'
  })
}

export interface WebVttPayload {
  text: Uint8Array
  identifier?: Uint8Array
  settings?: Uint8Array
}

/** WebM D_WEBVTT stores id and settings in the first two packet lines.
 * Matroska S_TEXT/WEBVTT instead uses BlockAdditional for those fields. */
export function webmCue(bytes: Uint8Array): WebVttPayload | null {
  const first = bytes.indexOf(10)
  const second = bytes.indexOf(10, first + 1)
  if (first < 0 || second < 0) {
    return null
  }
  const line = (start: number, end: number) => bytes.slice(start, bytes[end - 1] === 13 ? end - 1 : end)
  return { identifier: line(0, first), settings: line(first + 1, second), text: bytes.slice(second + 1) }
}

/** Collect simultaneous vttc boxes without trusting nested sample lengths. */
export function mp4Cues(bytes: Uint8Array): WebVttPayload[] {
  const result: WebVttPayload[] = []
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  function boxes(start: number, end: number, consume: (tag: string, start: number, end: number) => void) {
    let count = 0
    while (start + 8 <= end && ++count <= 4096) {
      let size = view.getUint32(start) || end - start
      let length = 8
      if (size === 1) {
        if (start + 16 > end) {
          return
        }
        size = Number(view.getBigUint64(start + 8))
        length = 16
      }
      if (size < length || size > end - start) {
        return
      }
      const tag = String.fromCharCode(bytes[start + 4], bytes[start + 5], bytes[start + 6], bytes[start + 7])
      consume(tag, start + length, start + size)
      start += size
    }
  }
  boxes(0, bytes.length, (tag, start, end) => {
    if (tag !== 'vttc') {
      return
    }
    const item: WebVttPayload = { text: null }
    boxes(start, end, (field, from, to) => {
      if (field === 'payl') {
        item.text = bytes.slice(from, to)
      }
      else if (field === 'iden') {
        item.identifier = bytes.slice(from, to)
      }
      else if (field === 'sttg') {
        item.settings = bytes.slice(from, to)
      }
    })
    if (item.text?.length) {
      result.push(item)
    }
  })
  return result
}
