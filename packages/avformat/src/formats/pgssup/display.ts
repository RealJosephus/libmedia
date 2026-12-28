/*
 * libmedia PGS SUP display reader
 *
 * 版权所有 (C) 2024 赵高兴
 * Copyright (C) 2024 Gaoxing Zhao
 *
 * 此文件是 libmedia 的一部分
 * This file is part of libmedia.
 *
 * libmedia 是自由软件；您可以根据 GNU Lesser General Public License（GNU LGPL）3.1
 * 或任何其更新的版本条款重新分发或修改它
 * libmedia is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 3.1 of the License, or (at your option) any later version.
 *
 * libmedia 希望能够为您提供帮助，但不提供任何明示或暗示的担保，包括但不限于适销性或特定用途的保证
 * 您应自行承担使用 libmedia 的风险，并且需要遵守 GNU Lesser General Public License 中的条款和条件。
 * libmedia is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
 * Lesser General Public License for more details.
 *
 */


import type { IOReader } from '@libmedia/common/io'

const MAX_BYTES = 4 * 1024 * 1024

type Reader = Pick<IOReader, 'getPos' | 'readBuffer' | 'skip' | 'seek'>
type Anchor = { pos: bigint, pts: bigint }

function unwrap(value: number, anchor?: bigint) {
  // The first PTS may already be in the upper half of the 32-bit clock.
  // Subsequent timestamps use a signed delta, including DTS before wrap.
  if (anchor == null) {
    return BigInt(value)
  }
  return anchor + BigInt((value - Number(anchor & 0xffffffffn)) | 0)
}

export function isSupHeader(header: Uint8Array) {
  return header[0] === 0x50 && header[1] === 0x47 && header[10] === 0x16 && header[11] * 256 + header[12] >= 11
}

/** Strip only the ten-byte SUP headers. The payload presented to a PGS
 * decoder (including the host delegate) is identical to Matroska/PES. */
export async function readSupDisplay(reader: Reader, lastPts?: bigint, scan = false) {
  const pos = reader.getPos()
  const buffers: Uint8Array[] = []
  let length = 0
  let pts: bigint, dts: bigint, key = false
  for (let count = 0; count < 8192; count++) {
    const header = await reader.readBuffer(13)
    if (header[0] !== 0x50 || header[1] !== 0x47) {
      return
    }
    const type = header[10]
    const size = header[11] * 256 + header[12]
    length += size + 3
    if (length > MAX_BYTES) {
      return
    }
    if (!count) {
      if (!isSupHeader(header)) {
        return
      }
      const clock = new DataView(header.buffer, header.byteOffset + 2, 8)
      pts = unwrap(clock.getUint32(0), lastPts)
      const decode = clock.getUint32(4)
      dts = decode ? unwrap(decode, pts) : pts
    }
    else if (type !== 0x14 && type !== 0x15 && type !== 0x17 && type !== 0x80) {
      return
    }
    if (type === 0x80 && size !== 0) {
      return
    }
    if (scan) {
      if (!count) {
        key = !!((await reader.readBuffer(8))[7] & 0xc0)
        await reader.skip(size - 8)
      }
      else if (size) {
        await reader.skip(size)
      }
    }
    else {
      buffers.push(header.subarray(10))
      if (size) {
        const payload = await reader.readBuffer(size)
        if (!count) {
          key = !!(payload[7] & 0xc0)
        }
        buffers.push(payload)
      }
    }
    if (type === 0x80) {
      const data = new Uint8Array(scan ? 0 : length)
      let offset = 0
      for (const buffer of buffers) {
        data.set(buffer, offset)
        offset += buffer.length
      }
      return { pos, pts, dts, key, data }
    }
  }
}

/** Scan from a known independent display, never from an arbitrary byte
 * that might be part of an RLE object. Keep a sparse bounded index for
 * areas visited only by seek, in addition to the normal packet index. */
export class SupIndex {
  private points: Anchor[] = []

  async locate(
    reader: Reader, size: bigint, target: bigint, byByte: boolean, samples: readonly Anchor[],
    atEnd?: () => boolean
  ) {
    let point: Anchor = { pos: 0n, pts: 0n }
    for (const list of [samples, this.points]) {
      for (const sample of list) {
        if ((byByte ? sample.pos : sample.pts) <= target && sample.pos >= point.pos) {
          point = sample
        }
      }
    }
    await reader.seek(point.pos)
    let last = point.pos ? point.pts : undefined
    while (size <= 0n || reader.getPos() < size) {
      const start = reader.getPos()
      let display: Awaited<ReturnType<typeof readSupDisplay>>
      try {
        display = await readSupDisplay(reader, last, true)
      }
      catch (error) {
        if (size <= 0n && reader.getPos() === start && atEnd?.()) {
          break
        }
        throw error
      }
      if (!display) {
        return
      }
      const { pts, pos, key } = display
      if (key && this.points.length < 65536 && (!this.points.length || pts - this.points[this.points.length - 1].pts >= 90000n)) {
        this.points.push({ pts, pos })
      }
      if (byByte && pos >= target) {
        return { pts, pos }
      }
      if (!byByte && pts > target) {
        break
      }
      if (key) {
        point = { pts, pos }
      }
      last = pts
    }
    return point
  }
}
