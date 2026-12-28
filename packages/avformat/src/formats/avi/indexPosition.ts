// AVI indices count bytes for fixed-size streams. Seek to the last sample
// at or before the requested stream tick, then rewind only video to a key.
export function sampleIndex(
  samples: readonly { dts: bigint, key: boolean }[], timestamp: bigint,
  sampleSize: number, video: boolean
) {
  if (!samples.length) {
    return -1
  }
  const target = timestamp * BigInt(Math.max(sampleSize, 1))
  let low = 0, high = samples.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (samples[mid].dts <= target) {
      low = mid + 1
    }
    else {
      high = mid
    }
  }
  let index = Math.max(0, low - 1)
  if (video) {
    while (index > 0 && !samples[index].key) {
      index--
    }
  }
  return index
}
