/*
 * libmedia PGS subtitle decoder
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


import { type AVPacket, type AVSubtitle, AVSubtitleType, getAVPacketData } from '@libmedia/avutil'
import Decoder from './Decoder'
import PGSDisplaySets, { type PGSDisplaySet } from './pgs/pgs'
import { decode } from '../util/rle'

export default class PgsDecoder extends Decoder {
  private parser = new PGSDisplaySets()
  private queue: AVSubtitle[] = []
  private pixels = 0

  private output(display: PGSDisplaySet) {
    if (this.queue.length >= 256) {
      return false
    }
    const { pts, duration, timeBase, width, height } = display
    const frame: AVSubtitle = { pts, duration, timeBase, width, height, rects: [] }
    for (const rect of display.rects) {
      this.pixels += rect.width * rect.height
      if (this.pixels > 2 * 4096 * 2160) {
        return false
      }
      const rgba = decode(rect.data, rect.palette, rect.width, rect.height)
      // Corruption invalidates this presentation only. The next display
      // set can still replace it, including an explicit clear.
      if (!rgba) {
        return false
      }
      frame.rects.push({
        type: AVSubtitleType.SUBTITLE_BITMAP,
        flags: rect.forced ? 1 : 0,
        image: new ImageData(rgba, rect.width, rect.height),
        x: rect.x, y: rect.y, cropX: rect.cropX, cropY: rect.cropY,
        cropWidth: rect.cropWidth, cropHeight: rect.cropHeight
      })
    }
    this.queue.push(frame)
    return true
  }

  public sendAVPacket(avpacket: pointer<AVPacket>): int32 {
    this.parser.push(getAVPacketData(avpacket), {
      pts: avpacket.pts,
      duration: avpacket.duration > 0n ? avpacket.duration : 0n,
      timeBase: { num: avpacket.timeBase.num, den: avpacket.timeBase.den }
    }, (display) => this.output(display))
    return 0
  }

  public receiveAVFrame(frame: AVSubtitle): int32 {
    const next = this.queue.shift()
    if (!next) {
      this.pixels = 0
      return 0
    }
    Object.assign(frame, next)
    if (!this.queue.length) {
      this.pixels = 0
    }
    return 1
  }

  public flush(): int32 {
    this.parser.flush((display) => this.output(display))
    return 0
  }
}
