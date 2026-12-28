// SPDX-License-Identifier: LGPL-3.0-or-later

export function selectInitialAudioTrack<T extends { id: number }>(streams: readonly T[], id: number | undefined, isAudio: (stream: T) => boolean) {
  if (id == null) {
    return
  }
  const selected = streams.find((stream) => stream.id === id && isAudio(stream))
  if (!selected) {
    throw new RangeError(`Unknown audio stream ID ${id}`)
  }
  return selected
}
