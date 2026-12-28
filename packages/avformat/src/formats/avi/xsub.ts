/** AVI uses chunk numbers as the index timestamps for DivX subtitles.
 * The two absolute times in a packet are the actual presentation clock. */
export function xsubTimes(bytes: Uint8Array) {
  if (bytes.length < 27 || bytes[0] !== 91 || bytes[13] !== 45 || bytes[26] !== 93) {
    return null
  }
  const read = (offset: number) => {
    if (bytes[offset + 2] !== 58 || bytes[offset + 5] !== 58 || bytes[offset + 8] !== 46) {
      return NaN
    }
    let time = 0
    for (let i = 0; i < 12; i++) {
      if (i === 2 || i === 5 || i === 8) {
        continue
      }
      const value = bytes[offset + i] - 48
      const base = i === 3 || i === 6 ? 6 : 10
      if (value < 0 || value >= base) {
        return NaN
      }
      time = time * base + value
    }
    return time
  }
  const start = read(1), end = read(14)
  return start < end ? { start: BigInt(start), duration: BigInt(end - start) } : null
}

/** The first unread video chunk is also the boundary of the subtitle
 * history. Search by position first, then probe only the relevant headers.
 * A malformed index entry must never make the binary search stall. */
export async function xsubWindow<T extends { pos: bigint }>(
  samples: T[], resume: bigint, target: bigint,
  timing: (sample: T) => Promise<ReturnType<typeof xsubTimes>>
) {
  let left = 0, right = samples.length
  while (left < right) {
    const mid = (left + right) >>> 1
    if (samples[mid].pos < resume) {
      left = mid + 1
    }
    else {
      right = mid
    }
  }
  const end = right
  left = 0
  while (left < right) {
    const mid = (left + right) >>> 1
    const cue = await timing(samples[mid])
    if (cue && cue.start <= target) {
      left = mid + 1
    }
    else {
      right = mid
    }
  }
  // An entry with a missing header can be skipped while scanning the
  // selected window. Include its last valid predecessor to cover a hold.
  while (left && !await timing(samples[left - 1])) {
    left--
  }
  return { start: Math.max(0, left - 1), end }
}
