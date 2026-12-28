// SPDX-License-Identifier: LGPL-3.0-or-later

export function avcCodecString(entry: string, profile: number, level: number, config?: Uint8Array) {
  const fields = config?.length >= 4 && config[0] === 1
    ? [config[1], config[2], config[3]] : [profile, 0, level]
  return entry + '.' + fields.map((value) => (value & 255).toString(16).padStart(2, '0')).join('')
}
