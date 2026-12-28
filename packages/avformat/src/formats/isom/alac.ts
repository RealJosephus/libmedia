// SPDX-License-Identifier: LGPL-3.0-or-later

const atomHeaderSize = 12
const cookieSize = 24
const alacTag = 0x616c6163

/** FFmpeg accepts a full QuickTime atom. Matroska stores the magic cookie inside it. */
export function alacDecoderConfig(cookie: Uint8Array): Uint8Array {
  if (cookie.length < cookieSize) {
    throw new RangeError('Incomplete ALAC magic cookie')
  }
  const atom = new Uint8Array(atomHeaderSize + cookie.length)
  const view = new DataView(atom.buffer)
  view.setUint32(0, atom.length)
  view.setUint32(4, alacTag)
  atom.set(cookie, atomHeaderSize)
  return atom
}

export function alacMagicCookie(atom: Uint8Array): Uint8Array {
  if (atom.length < atomHeaderSize + cookieSize) {
    throw new RangeError('Incomplete ALAC configuration atom')
  }
  const view = new DataView(atom.buffer, atom.byteOffset, atom.byteLength)
  if (view.getUint32(0) !== atom.length || view.getUint32(4) !== alacTag || view.getUint32(8) !== 0) {
    throw new RangeError('Invalid ALAC configuration atom')
  }
  return atom.subarray(atomHeaderSize)
}
