// Interpolate decode timestamps between PES headers. MPEG picture headers
// carry the temporal reference for presentation order inside the GOP.
export function getPictureTimestamps(
  pictures: Uint8Array[],
  firstDts: bigint,
  firstPts: bigint,
  nextDts: bigint,
  nextPts: bigint
) {
  const count = BigInt(pictures.length)
  const span = nextDts - firstDts
  const ticks = (n: number) => span * BigInt(n) / count
  let groupStart: bigint | undefined

  return pictures.map((data, index) => {
    const dts = firstDts + ticks(index)
    let pts = firstPts + (nextPts - firstPts) * BigInt(index) / count

    for (let i = 0; i + 5 < data.length; i++) {
      if (data[i] || data[i + 1] || data[i + 2] !== 1) {
        continue
      }
      const code = data[i + 3]
      if (code === 0xb8 && index > 0) {
        // A new GOP may decode its first reference before earlier B pictures.
        groupStart = dts + ticks(1)
      }
      if (code !== 0) {
        continue
      }
      const order = (data[i + 4] << 2) | (data[i + 5] >> 6)
      if (index === 0) {
        groupStart = firstPts - ticks(order)
      }
      else if (groupStart !== undefined && span > 0n) {
        const time = groupStart + ticks(order)
        // Allow one rounding tick. Ignore a broken reference that would stall playback.
        if (time >= dts - 1n && time <= dts + 90000n) {
          pts = time
        }
      }
      break
    }
    return { dts, pts }
  })
}
