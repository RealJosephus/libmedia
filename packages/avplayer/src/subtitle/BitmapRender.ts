/*
 * libmedia PGS bitmap renderer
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


import type { AVSubtitle } from '@libmedia/avutil'
import type { Render, RenderOptions } from './Render'

/** Queue complete compositions, including explicit clears. A durationless
 * display stays visible until replaced, without waiting for a later packet
 * or forcing a sparse subtitle track to drive audio/video demux. */
export class BitmapRender implements Render {
  private canvas = document.createElement('canvas')
  private raster = document.createElement('canvas')
  private context = this.canvas.getContext('2d')
  private scratch = this.raster.getContext('2d')
  private active?: AVSubtitle
  private pending: AVSubtitle[] = []

  constructor(options: RenderOptions) {
    this.canvas.className = 'avplayer-bitmap-subtitle-canvas'
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none;'
    this.canvas.setAttribute('aria-hidden', 'true')
    this.updateVideoResolution(options.videoWidth, options.videoHeight)
    options.container.appendChild(this.canvas)
  }

  public updateVideoResolution(width: number, height: number) {
    // Compositions use their own authored coordinate system. Never erase
    // the active canvas just because the video rendition changed size.
    if (!this.active && width > 0 && height > 0 && width * height <= 4096 * 2160) {
      this.canvas.width = width
      this.canvas.height = height
    }
  }

  public render(item: AVSubtitle) {
    this.pending.push(item)
  }

  public canPull() {
    return this.pending.length === 0
  }

  public clear(pts: bigint) {
    let next = this.active
    while (this.pending.length && this.pending[0].pts <= pts) {
      next = this.pending.shift()
    }
    if (next && (!next.rects.length || (next.duration > 0n && pts >= next.pts + next.duration))) {
      next = undefined
    }
    if (this.active !== next) {
      this.active = next
      this.context.clearRect(0, 0, this.canvas.width, this.canvas.height)
      if (next) {
        this.draw(next)
      }
    }
    return !!this.pending.length || !!next && next.duration > 0n
  }

  private draw(frame: AVSubtitle) {
    if (this.canvas.width !== frame.width) {
      this.canvas.width = frame.width
    }
    if (this.canvas.height !== frame.height) {
      this.canvas.height = frame.height
    }
    for (const rect of frame.rects) {
      const { image, x, y, cropX, cropY, cropWidth, cropHeight } = rect
      if (!image) {
        continue
      }
      // putImageData overwrites transparent pixels. Composite each clipped
      // object through source-over so overlapping windows remain visible.
      this.raster.width = cropWidth
      this.raster.height = cropHeight
      this.scratch.putImageData(image, -cropX, -cropY, cropX, cropY, cropWidth, cropHeight)
      this.context.drawImage(this.raster, x, y)
    }
  }

  public clearAll() {
    this.pending.length = 0
    this.active = undefined
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height)
    this.raster.width = 0
  }

  public destroy() {
    this.clearAll()
    this.canvas.remove()
    this.canvas.width = 0
  }
}
