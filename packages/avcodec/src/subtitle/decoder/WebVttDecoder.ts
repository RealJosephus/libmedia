/*
 * libmedia webvtt decode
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

import {
  type AVPacket,
  type AVSubtitle,
  getAVPacketData,
  getAVPacketSideData,
  AVPacketSideDataType,
  AVSubtitleType,
  type AVRational
} from '@libmedia/avutil'

import {
  AV_MILLI_TIME_BASE
} from '@libmedia/avutil/internal'

import { text, time } from '@libmedia/common'
import { mapUint8Array } from '@libmedia/cheap'
import Decoder from './Decoder'

export default class WebVttDecoder extends Decoder {

  private queue: {
    pts: int64
    duration: int64
    context: string
    settings?: string
    identifier?: string
    timeBase: AVRational
  }[]

  constructor() {
    super()
    this.queue = []
  }

  public sendAVPacket(avpacket: pointer<AVPacket>): int32 {
    const context = text.decode(getAVPacketData(avpacket))
    if (!context || context === '\0') {
      return 0
    }
    const sideText = (type: AVPacketSideDataType) => {
      const field = getAVPacketSideData(avpacket, type)
      return field ? text.decode(mapUint8Array(field.data, field.size)) : undefined
    }
    const settings = sideText(AVPacketSideDataType.AV_PKT_DATA_WEBVTT_SETTINGS)
    const identifier = sideText(AVPacketSideDataType.AV_PKT_DATA_WEBVTT_IDENTIFIER)
    let startPts = avpacket.pts
    const endPts = startPts + avpacket.duration
    let at = 0, visible = ''
    const push = (end: int64) => {
      if (visible && end > startPts) {
        this.queue.push({
          context: visible, settings, identifier, pts: startPts, duration: end - startPts,
          timeBase: { den: avpacket.timeBase.den, num: avpacket.timeBase.num }
        })
      }
    }
    const timestamps = /<((?:\d{2,}:)?\d{2}:\d{2}\.\d{1,3})>/g
    let match: RegExpExecArray
    while ((match = timestamps.exec(context))) {
      visible += context.slice(at, match.index)
      at = timestamps.lastIndex
      const pts = time.hhColonDDColonSSDotMill2Int64(match[1])
      if (pts <= startPts || pts >= endPts) {
        continue
      }
      push(pts)
      startPts = pts
    }
    visible += context.slice(at)
    push(endPts)
    return 0
  }

  public receiveAVFrame(sub: AVSubtitle): int32 {
    if (this.queue.length) {
      const item = this.queue.shift()!
      sub.pts = item.pts
      sub.duration = item.duration
      sub.timeBase.den = AV_MILLI_TIME_BASE
      sub.timeBase.num = 1
      sub.rects.push({
        type: AVSubtitleType.SUBTITLE_WEBVTT,
        text: item.context,
        settings: item.settings,
        identifier: item.identifier,
        flags: 0
      })
      return 1
    }
    return 0
  }

  public flush(): int32 {
    return 0
  }
}
