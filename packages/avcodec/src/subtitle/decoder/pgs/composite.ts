/*
 * libmedia PGS worker compositor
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


import PGSDisplaySets, { type PGSDisplaySet, type PGSRect } from './pgs'
import { decode, validRuns } from '../../util/rle'

interface Layer {
  rect: PGSRect
  rgba: Uint8ClampedArray
}

function compose({ rects, width: screenWidth, height: screenHeight }: PGSDisplaySet) {
  const layers: Layer[] = []
  let left = screenWidth, top = screenHeight, right = 0, bottom = 0
  for (const rect of rects) {
    const { data, palette, width, height, x, y, cropX, cropY, cropWidth, cropHeight } = rect
    const rgba = decode(data, palette, width, height)
    if (!rgba) {
      return
    }
    // Source-over never decreases the destination alpha, so the union of
    // clipped nonzero pixels is already the final minimal bounding box.
    for (let row = 0; row < cropHeight; row++) {
      const rowAlpha = ((cropY + row) * width + cropX) * 4 + 3
      let start = 0
      while (start < cropWidth && !rgba[rowAlpha + start * 4]) {
        start++
      }
      if (start === cropWidth) {
        continue
      }
      let end = cropWidth
      while (!rgba[rowAlpha + (end - 1) * 4]) {
        end--
      }
      left = Math.min(left, x + start)
      right = Math.max(right, x + end)
      top = Math.min(top, y + row)
      bottom = Math.max(bottom, y + row + 1)
    }
    layers.push({ rect, rgba })
  }
  if (right <= left || bottom <= top) {
    return
  }
  const imageData = new ImageData(right - left, bottom - top)
  const output = imageData.data
  for (const { rect, rgba } of layers) {
    const x0 = Math.max(left, rect.x), x1 = Math.min(right, rect.x + rect.cropWidth)
    const y0 = Math.max(top, rect.y), y1 = Math.min(bottom, rect.y + rect.cropHeight)
    for (let y = y0; y < y1; y++) {
      let src = ((rect.cropY + y - rect.y) * rect.width + rect.cropX + x0 - rect.x) * 4
      let dest = ((y - top) * imageData.width + x0 - left) * 4
      for (let x = x0; x < x1; x++, src += 4, dest += 4) {
        const alpha = rgba[src + 3]
        if (!alpha) {
          continue
        }
        const back = output[dest + 3] * (255 - alpha)
        if (!back) {
          output[dest] = rgba[src]
          output[dest + 1] = rgba[src + 1]
          output[dest + 2] = rgba[src + 2]
          output[dest + 3] = alpha
          continue
        }
        // Both ImageData and the palette use straight (unpremultiplied)
        // RGBA. Retain the full weights until the last byte conversion.
        const front = alpha * 255
        const sum = front + back
        for (let channel = 0; channel < 3; channel++) {
          output[dest + channel] = (rgba[src + channel] * front + output[dest + channel] * back) / sum
        }
        output[dest + 3] = sum / 255
      }
    }
  }
  return { imageData, bounds: true as const, offsetX: left, offsetY: top, screenWidth, screenHeight }
}

/** Rebuild the selected display from its recovery point. Only the target
 * allocates pixel planes. No clock, cache or worker state is shared by
 * simultaneous tracks or by successive seeks. */
export function decodePgs(displays: readonly { data: Uint8Array }[], first: number, index: number) {
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(index) || first < 0 || index < first
    || index >= displays.length || index - first >= 65536) {
    return
  }
  const parser = new PGSDisplaySets()
  const validated = new WeakSet<Uint8Array>()
  let target: PGSDisplaySet | undefined
  let bytes = 0
  for (let i = first; i <= index; i++) {
    const data = displays[i]?.data
    if (!(data instanceof Uint8Array)) {
      continue
    }
    bytes += data.byteLength
    if (bytes > 256 * 1024 * 1024) {
      return
    }
    parser.readDisplay(data, (display) => {
      if (i === index) {
        target = display
        return
      }
      // A broken update must not overwrite an earlier valid cached object.
      // Check compressed runs only once even across a long palette fade.
      for (const rect of display.rects) {
        if (validated.has(rect.data)) {
          continue
        }
        if (!validRuns(rect.data, rect.width, rect.height)) {
          return false
        }
        validated.add(rect.data)
      }
    })
  }
  if (target) {
    return compose(target)
  }
}
