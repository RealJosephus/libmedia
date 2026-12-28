// Verify the entire Block before the demuxer allocates any packets. All
// offsets below are relative to the Block payload, including lacing headers.
export function blockLayout(data: Uint8Array, grouped: boolean) {
  const width = Math.clz32(data[0]) - 23
  if (width > 8 || data.length <= width + 3) {
    return
  }
  let track = data[0] & (255 >> width)
  for (let i = 1; i < width; i++) {
    track = track * 256 + data[i]
  }
  // Never truncate an out-of-range TrackNumber to another decoder stream.
  const flags = data[width + 2]
  if (!track || track > 0xffffffff || (flags & (grouped ? 0xf0 : 0x70))) {
    return
  }
  const timestamp = (data[width] << 24 >> 16) | data[width + 1]
  let offset = width + 3
  const mode = (flags >>> 1) & 3
  if (!mode) {
    return { track, timestamp, flags, offset, sizes: [data.length - offset] }
  }

  const count = data[offset++] + 1
  if (count < 2 || data.length - offset < count) {
    return
  }
  if (mode === 2) {
    const size = (data.length - offset) / count
    if (Number.isInteger(size)) {
      return { track, timestamp, flags, offset, sizes: new Array<number>(count).fill(size) }
    }
    return
  }

  let total = 0
  const sizes: number[] = []
  for (let i = 0; i < count - 1; i++) {
    let size = 0
    if (mode === 1) {
      // Xiph lengths end with a byte below 255, including exact multiples.
      let next: number
      do {
        if (offset >= data.length) {
          return
        }
        next = data[offset++]
        size += next
      } while (next === 255)
    }
    else {
      // EBML uses an unsigned first length, then biased signed deltas.
      // Remove the bias before converting even a small eight-byte delta.
      const length = Math.clz32(data[offset]) - 23
      if (length > 8 || offset + length > data.length) {
        return
      }
      let value = BigInt(data[offset++] & (255 >> length))
      for (let j = 1; j < length; j++) {
        value = (value << 8n) | BigInt(data[offset++])
      }
      if (i) {
        value += BigInt(sizes[i - 1]) - ((1n << BigInt(7 * length - 1)) - 1n)
      }
      size = Number(value)
    }
    total += size
    if (size < 1 || total + count - i - 1 > data.length - offset) {
      return
    }
    sizes.push(size)
  }
  sizes.push(data.length - offset - total)
  return { track, timestamp, flags, offset, sizes }
}
