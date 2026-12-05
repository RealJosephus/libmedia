import type { CuePoint } from './type'

export interface IndexedSubtitle {
  track: number
  time: bigint
  duration: bigint
  cluster: bigint
  relative: bigint
}

/** Revisit just the indexed subtitle blocks which span the selected video cluster. */
export function subtitlesAtSeek(cues: readonly CuePoint[], tracks: Set<number>, target: bigint, cluster: bigint) {
  const blocks: IndexedSubtitle[] = []
  for (const cue of cues) {
    const time = cue.time ?? 0n
    if (time > target) break
    for (const p of cue.pos ?? []) {
      if (p.track === undefined || !tracks.has(p.track) || p.pos === undefined || p.pos >= cluster
        || !p.duration || time + p.duration <= target) continue
      if (p.relative === undefined) cluster = p.pos
      else blocks.push({ track: p.track, time, duration: p.duration, cluster: p.pos, relative: p.relative })
    }
  }
  // Older indexes may give only the cluster. Its packets will arrive during ordinary demuxing.
  return { cluster, blocks: blocks.filter(block => block.cluster < cluster) }
}
