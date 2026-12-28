// OpusHead, CodecDelay and DiscardPadding describe the decoded 48 kHz
// timeline. Matroska BlockDuration can instead be the shortened play time.
export function opusSamples(nanoseconds: bigint) {
  const magnitude = nanoseconds < 0n ? -nanoseconds : nanoseconds
  const samples = (magnitude * 48000n + 500000000n) / 1000000000n
  return nanoseconds < 0n ? -samples : samples
}

export function opusBlockStart(time: bigint, scale: bigint, delay: bigint, next?: bigint) {
  const start = opusSamples(time * scale - delay)
  if (next != null) {
    // Muxers round timestamps independently. Follow the packet TOCs within
    // one tick, without closing real gaps or bridging discontinuities.
    const delta = next > start ? next - start : start - next
    if (delta <= opusSamples(scale) && delta <= 48n) {
      return next
    }
  }
  return start
}

export function opusDiscard(lengths: number[], padding: bigint) {
  const samples = opusSamples(padding)
  const trims = lengths.map(() => ({ start: 0, end: 0 }))
  let left = Number(samples < 0n ? -samples : samples)
  for (let n = 0; n < lengths.length && left > 0; n++) {
    const index = samples < 0n ? n : lengths.length - n - 1
    const skip = Math.min(left, lengths[index])
    trims[index][samples < 0n ? 'start' : 'end'] = skip
    left -= skip
  }
  return trims
}
