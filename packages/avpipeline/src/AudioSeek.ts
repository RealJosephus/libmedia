/** A decoded frame covers a half-open interval of PCM. Return the number
 * of samples strictly before the requested millisecond, not a frame count.
 * Do the comparison in the original rational clock: -1 sample must not
 * round to zero even with a 90 kHz or 44.1 kHz source. */
export function samplesBeforeSeek(pts: bigint, numerator: number, denominator: number, rate: number, count: number, target: bigint) {
  if (numerator <= 0 || denominator <= 0 || rate <= 0 || count <= 0) {
    return count
  }
  const difference = target * BigInt(denominator) - pts * BigInt(numerator) * 1000n
  if (difference <= 0n) {
    return 0
  }
  const units = BigInt(denominator) * 1000n
  const samples = (difference * BigInt(rate) + units - 1n) / units
  return samples >= BigInt(count) ? count : Number(samples)
}
