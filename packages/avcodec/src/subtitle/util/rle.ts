/*
 * libmedia PGS run-length decoding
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


/** A PGS run may never cross a scanline. The implicit run color is
 * palette index zero, which need not be transparent. */
function readRuns(data: Uint8Array, width: number, height: number, output?: Uint32Array, palette?: Uint32Array) {
  let pos = 0
  let row = 0
  let col = 0
  while (pos < data.length) {
    if (row >= height) {
      return
    }
    let color = data[pos++]
    let length = 1
    if (!color) {
      if (pos >= data.length) {
        return
      }
      const flags = data[pos++]
      if (!flags) {
        if (col !== width) {
          return
        }
        col = 0
        row++
        continue
      }
      length = flags & 0x3f
      if (flags & 0x40) {
        if (pos >= data.length) {
          return
        }
        length = length * 256 + data[pos++]
      }
      if (!length) {
        return
      }
      if (flags & 0x80) {
        if (pos >= data.length) {
          return
        }
        color = data[pos++]
      }
    }
    if (length > width - col) {
      return
    }
    const at = row * width + col
    if (output) {
      output.fill(palette![color], at, at + length)
    }
    col += length
  }
  // Some Matroska muxers omit the last line terminator.
  return row === height || (row === height - 1 && col === width)
}

export function validRuns(data: Uint8Array, width: number, height: number) {
  return !!readRuns(data, width, height)
}

export function decode(data: Uint8Array, palette: Uint32Array, width: number, height: number) {
  if (width <= 0 || height <= 0 || width * height > 4096 * 2160 || palette.length !== 256) {
    return
  }
  const pixels = new Uint8ClampedArray(width * height * 4)
  if (readRuns(data, width, height, new Uint32Array(pixels.buffer), palette)) {
    return pixels
  }
}
