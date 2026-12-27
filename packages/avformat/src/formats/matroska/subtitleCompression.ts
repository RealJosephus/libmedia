import type { TrackEncoding } from './type'

// ContentEncodingOrder is the encoder's order. Decode in the reverse order,
// keeping the frame and CodecPrivate scopes separate on the same track.
export function subtitleEncodings(entries: readonly TrackEncoding[]) {
  const sorted = entries.slice().sort((a, b) => (b.order ?? 0) - (a.order ?? 0))
  const orders = new Set<number>()
  for (const entry of sorted) {
    const order = entry.order ?? 0
    const scope = entry.scope ?? 1
    const algo = entry.compression?.algo ?? 0
    if (orders.has(order) || scope < 1 || scope > 3 || entry.type || !entry.compression
      || (algo === 0 ? typeof DecompressionStream === 'undefined' : algo !== 3 || !entry.compression.settings?.data)) {
      return null
    }
    orders.add(order)
  }
  return sorted
}

async function inflate(source: Uint8Array, limit: number) {
  // A block can reside in a shared WASM buffer. Copy only its encoded extent
  // and stop at the output limit before collecting an unbounded response.
  const reader = new Blob([Uint8Array.from(source)]).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > limit) {
        await reader.cancel()
        return null
      }
      chunks.push(chunk.value)
    }
  }
  catch {
    return null
  }
  finally {
    reader.releaseLock()
  }
  if (chunks.length === 1) return chunks[0]
  const data = new Uint8Array(length)
  let pos = 0
  for (const chunk of chunks) {
    data.set(chunk, pos)
    pos += chunk.length
  }
  return data
}

export async function decodeSubtitleData(source: Uint8Array, encodings: readonly TrackEncoding[], scope: 1 | 2,
  limit = 4 * 1024 * 1024): Promise<Uint8Array | null> {
  if (source.length > limit) return null
  let data = source
  for (const entry of encodings) {
    if (!((entry.scope ?? 1) & scope)) continue
    if (entry.compression.algo === 3) {
      const header = entry.compression.settings.data
      if (header.length + data.length > limit) return null
      const expanded = new Uint8Array(header.length + data.length)
      expanded.set(header)
      expanded.set(data, header.length)
      data = expanded
    }
    else {
      const expanded = await inflate(data, limit)
      if (!expanded) return null
      data = expanded
    }
  }
  return data
}
