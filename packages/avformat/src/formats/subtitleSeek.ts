/** Cues are ordered by start time. An earlier long-running cue can outlive several later ones. */
export default function firstUnexpiredCue<T>(cues: readonly T[], timestamp: bigint, end: (cue: T) => bigint) {
  const index = cues.findIndex((cue) => end(cue) > timestamp)
  return index < 0 ? cues.length : index
}
