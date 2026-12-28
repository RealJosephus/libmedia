// SPDX-License-Identifier: LGPL-3.0-or-later

type DolbyConfig = { profile: number; level: number; compatibleBase: boolean }

export function selectHevcSampleEntry(
  base: string, inputEntry: string, dolby: DolbyConfig | undefined,
  supports: (type: string) => boolean
) {
  const outOfBand = inputEntry === 'hvc1' || inputEntry === 'dvh1'
  const candidates: string[] = []
  if (dolby) {
    const suffix = [dolby.profile, dolby.level].map((value) => value.toString().padStart(2, '0')).join('.')
    if (outOfBand) {
      candidates.push('dvh1.' + suffix)
    }
    candidates.push('dvhe.' + suffix)
  }
  if (!dolby || dolby.compatibleBase) {
    const suffix = base.slice(base.indexOf('.'))
    if (outOfBand) {
      candidates.push('hvc1' + suffix)
    }
    candidates.push('hev1' + suffix)
  }
  for (const codec of candidates) {
    const mime = `video/mp4; codecs="${codec}"`
    if (supports(mime)) {
      return { mime, entry: codec.slice(0, 4) }
    }
  }
}
