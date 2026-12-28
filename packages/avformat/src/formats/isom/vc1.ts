// SPDX-License-Identifier: LGPL-3.0-or-later

import type { IOReader } from '@libmedia/common/io'

/** Strip the seven-byte Advanced Profile descriptor preceding the sequence header. */
export async function readVC1DecoderConfig(reader: IOReader, size: number): Promise<Uint8Array | undefined> {
  if (size <= 7 || size >= 1 << 28) {
    if (size > 0) {
      await reader.skip(size)
    }
    return
  }
  if (((await reader.readUint8()) & 0xf0) !== 0xc0) {
    await reader.skip(size - 1)
    return
  }
  await reader.skip(6)
  return reader.readBuffer(size - 7)
}
