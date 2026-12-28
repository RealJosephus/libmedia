/*
 * libmedia PGS SUP demuxer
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


import type { AVIFormatContext } from '../AVFormatContext'
import IFormat from './IFormat'
import { isSupHeader, readSupDisplay, SupIndex } from './pgssup/display'
import { memcpyFromUint8Array } from '@libmedia/cheap'
import { IOError } from '@libmedia/common/io'
import {
  AVFormat,
  AVMediaType,
  AVCodecID,
  type AVPacket,
  type AVStream,
  avMalloc,
  addAVPacketData,
  errorType,
  AVSeekFlags,
  AVPacketFlags
} from '@libmedia/avutil'

export default class IPgsSupFormat extends IFormat {
  public type: AVFormat = AVFormat.PGSSUP

  private previous?: bigint
  private size = 0n
  private index = new SupIndex()

  public init(formatContext: AVIFormatContext) {
    this.previous = undefined
    this.index = new SupIndex()
    formatContext.ioReader.setEndian(true)
  }

  public async readHeader(formatContext: AVIFormatContext) {
    const reader = formatContext.ioReader
    if (!isSupHeader(await reader.peekBuffer(13))) {
      return errorType.DATA_INVALID
    }
    this.size = await reader.fileSize()
    const stream = formatContext.createStream()
    stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_HDMV_PGS_SUBTITLE
    stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_SUBTITLE
    stream.timeBase.den = 90000
    stream.timeBase.num = 1
    return 0
  }

  public async readAVPacket(formatContext: AVIFormatContext, avpacket: pointer<AVPacket>) {
    const reader = formatContext.ioReader
    if (this.size > 0n && reader.getPos() >= this.size) {
      return IOError.END
    }
    const display = await readSupDisplay(reader, this.previous)
    if (!display) {
      return errorType.DATA_INVALID
    }
    this.previous = display.pts
    const stream = formatContext.streams[0]
    avpacket.streamIndex = stream.index
    avpacket.timeBase = stream.timeBase
    avpacket.duration = 0n
    if (display.key) {
      avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_KEY
    }
    avpacket.dts = display.dts
    avpacket.pts = display.pts
    avpacket.pos = display.pos
    const data: pointer<uint8> = avMalloc(display.data.length)
    memcpyFromUint8Array(data, display.data.length, display.data)
    addAVPacketData(avpacket, data, display.data.length)
    return 0
  }

  public async seek(formatContext: AVIFormatContext, stream: AVStream, timestamp: int64, flags: int32): Promise<int64> {
    const reader = formatContext.ioReader
    const now = reader.getPos()
    const byByte = !!(flags & AVSeekFlags.BYTE)
    if (byByte && this.size <= 0n) {
      return static_cast<int64>(errorType.FORMAT_NOT_SUPPORT)
    }
    if (timestamp < 0n) {
      timestamp = 0n
    }
    if (byByte && ((flags & AVSeekFlags.ANY) || timestamp >= this.size)) {
      await reader.seek(timestamp < this.size ? timestamp : this.size, false, false)
      this.previous = undefined
      return now
    }
    const point = await this.index.locate(
      reader, this.size, timestamp, byByte, stream?.sampleIndexes ?? [],
      () => reader.error === IOError.END
    )
    if (!point) {
      await reader.seek(now, false, false)
      return static_cast<int64>(errorType.DATA_INVALID)
    }
    await reader.seek(point.pos)
    this.previous = point.pos ? point.pts : undefined
    return now
  }

  public getAnalyzeStreamsCount() {
    return 1
  }
}
