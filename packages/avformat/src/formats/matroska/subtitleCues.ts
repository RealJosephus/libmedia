import type { CuePoint } from './type'

export interface IndexedSubtitle {
  track: number
  time: bigint
  duration: bigint
  cluster: bigint
  relative: bigint
}

/** Revisit just the indexed subtitle blocks which span the selected video cluster. */
export function subtitlesAtSeek(cues: readonly CuePoint[], tracks: Set<number>, target: bigint, cluster: bigint,
  bitmapTracks = new Set<number>()) {
  const blocks: IndexedSubtitle[] = []
  const displays = new Map<number, { time: bigint, positions: NonNullable<CuePoint['pos']> }>()
  for (const cue of cues) {
    const time = cue.time ?? 0n
    if (time > target) break
    for (const p of cue.pos ?? []) {
      if (p.track === undefined || !tracks.has(p.track) || p.pos === undefined) continue
      if (bitmapTracks.has(p.track)) {
        // PGS has explicit clear compositions. An index can contain only
        // the start time, or several pieces of the same display set.
        const previous = displays.get(p.track)
        if (previous?.time === time) previous.positions.push(p)
        else displays.set(p.track, { time, positions: [p] })
        continue
      }
      if (p.pos >= cluster || !p.duration || time + p.duration <= target) continue
      if (p.relative === undefined) cluster = p.pos
      else blocks.push({ track: p.track, time, duration: p.duration, cluster: p.pos, relative: p.relative })
    }
  }
  for (const [track, display] of displays) {
    const time = display.time
    for (const p of display.positions) {
      if (p.pos >= cluster || p.duration && time + p.duration <= target) continue
      if (p.relative === undefined) cluster = p.pos
      else blocks.push({ track, time, duration: p.duration || 0n, cluster: p.pos, relative: p.relative })
    }
  }
  // Older indexes may give only the cluster. Its packets will arrive during ordinary demuxing.
  return { cluster, blocks: blocks.filter(block => block.cluster < cluster) }
}
