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
  bitmapTracks = new Set<number>(), delays = new Map<number, bigint>(), dependent = new Set<number>()) {
  const history = new Map<number, IndexedSubtitle[]>()
  const queued: IndexedSubtitle[] = []
  const blocks: IndexedSubtitle[] = []
  const displays = new Map<number, { time: bigint, positions: NonNullable<CuePoint['pos']> }>()
  for (const cue of cues) {
    const time = cue.time ?? 0n
    if (time > target) break
    for (const p of cue.pos ?? []) {
      if (p.track === undefined || !tracks.has(p.track) || p.pos === undefined) continue
      // A positive delay can move both an active cue and later, still
      // unpublished cues to the far side of the video keyframe.
      const offset = delays.get(p.track) ?? 0n
      const position = offset > 0n ? target - offset : target
      if (time > position && p.pos < cluster) {
        if (p.relative === undefined) cluster = p.pos
        else queued.push({ track: p.track, time, duration: p.duration || 0n, cluster: p.pos, relative: p.relative })
        continue
      }
      if (bitmapTracks.has(p.track)) {
        if (dependent.has(p.track) && p.pos < cluster && p.relative !== undefined) {
          let prior = history.get(p.track)
          if (!prior) history.set(p.track, prior = [])
          prior.push({ track: p.track, time, duration: p.duration || 0n, cluster: p.pos, relative: p.relative })
          if (prior.length > 128) prior.shift()
        }
        // PGS has explicit clear compositions. An index can contain only
        // the start time, or several pieces of the same display set.
        const previous = displays.get(p.track)
        if (previous?.time === time) previous.positions.push(p)
        else displays.set(p.track, { time, positions: [p] })
        continue
      }
      if (p.pos >= cluster || !p.duration || time + p.duration <= position) continue
      if (p.relative === undefined) cluster = p.pos
      else blocks.push({ track: p.track, time, duration: p.duration, cluster: p.pos, relative: p.relative })
    }
  }
  for (const [track, display] of displays) {
    const time = display.time
    const offset = delays.get(track) ?? 0n
    const position = offset > 0n ? target - offset : target
    for (const p of display.positions) {
      if (p.pos >= cluster || p.duration && time + p.duration <= position) continue
      if (p.relative === undefined) cluster = p.pos
      else blocks.push({ track, time, duration: p.duration || 0n, cluster: p.pos, relative: p.relative })
    }
  }
  // Older indexes may give only the cluster. Its packets will arrive during ordinary demuxing.
  return { cluster, blocks: blocks.concat(queued).filter(block => block.cluster < cluster), history }
}
