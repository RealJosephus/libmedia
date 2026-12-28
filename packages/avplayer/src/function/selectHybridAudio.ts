// SPDX-License-Identifier: LGPL-3.0-or-later

interface AudioTrack {
  id: number
  independent: boolean
  encrypted: boolean
}

/** Retain the container's preferred audio track when any clear track needs the independent renderer. */
export function selectHybridAudio(tracks: AudioTrack[], preferredId: number) {
  if (tracks.some((track) => track.encrypted) || !tracks.some((track) => track.independent)) {
    return -1
  }
  return tracks.find((track) => track.id === preferredId)?.id ?? tracks[0].id
}
