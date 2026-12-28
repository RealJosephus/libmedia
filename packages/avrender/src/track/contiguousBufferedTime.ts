/** Duration that can be played from this position before encountering a gap. */
export default function contiguousBufferedTime(ranges: TimeRanges, position: number): number {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) > position) {
      return 0
    }
    if (ranges.end(i) > position) {
      return ranges.end(i) - position
    }
  }
  return 0
}
