// A paused track has no running loop to top up a short seek refill.
export function seekRefillDuration(cacheMs: bigint, paused: boolean, minBufferSeconds: number) {
  if (!paused) {
    return cacheMs
  }
  const minimum = BigInt(Math.ceil(minBufferSeconds * 1000))
  return cacheMs < minimum ? minimum : cacheMs
}

// A reference picture may be presented after B pictures still waiting in
// decode order. Keep pulling until both clocks cover the requested interval.
export function seekPacketTime(pts: bigint, dts: bigint, missing: bigint) {
  if (dts === missing) {
    return pts
  }
  return pts === missing || dts < pts ? dts : pts
}
