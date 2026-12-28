// SPDX-License-Identifier: LGPL-3.0-or-later

export function hevcCodecString(entry: string, profile: number, level: number, record?: Uint8Array) {
  if (!record || record.length < 13 || record[0] !== 1) {
    return `${entry}.${profile}.0.L${level}`
  }
  const space = ['', 'A', 'B', 'C'][record[1] >>> 6]
  const tier = (record[1] & 0x20) ? 'H' : 'L'
  // ISO/IEC 14496-15 numbers compatibility flags in transmission order, starting at bit zero.
  let compatibility = 0
  for (let bit = 0; bit < 32; bit++) {
    if (record[2 + (bit >>> 3)] & (0x80 >>> (bit & 7))) {
      compatibility += 2 ** bit
    }
  }
  const fields = [entry, space + (record[1] & 31), compatibility.toString(16).toUpperCase(), tier + record[12]]
  let end = 12
  while (end > 6 && !record[end - 1]) {
    end--
  }
  for (let i = 6; i < end; i++) {
    fields.push(record[i].toString(16).toUpperCase().padStart(2, '0'))
  }
  return fields.join('.')
}
