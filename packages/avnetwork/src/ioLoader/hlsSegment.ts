import type { Byterange, Segment } from '@libmedia/avprotocol/m3u8/types'

export function segmentIV(iv: Uint8Array | undefined, sequence: string): ArrayBuffer {
  if (iv) return new Uint8Array(iv).buffer
  const buffer = new ArrayBuffer(16)
  const value = BigInt(sequence)
  if (value < 0n || value > 0xffffffffffffffffn) throw new RangeError('HLS media sequence exceeds uint64')
  new DataView(buffer).setBigUint64(8, value, false)
  return buffer
}

export function segmentRange(range?: Byterange) {
  if (!range) return { from: 0, to: -1 }
  const { offset, length } = range
  const end = offset + (length - 1)
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || !Number.isSafeInteger(end)) {
    throw new RangeError('Invalid HLS byte range')
  }
  return { from: offset, to: end }
}

export function initSectionId(segment: Segment) {
  const map = segment.map
  if (!map?.uri) return null
  return JSON.stringify([segment.discontinuitySequence, map.uri, map.byterange?.offset, map.byterange?.length,
    map.key?.uri, map.key?.method, map.key?.iv?.join(',')])
}
