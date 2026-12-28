/*
 * libmedia subrip decoder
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
import firstUnexpiredCue from './subtitleSeek'
import { mapDocumentTime, readSubtitleDocument } from './subtitleDocument'
import { subtitleLine, SubtitleOverlap } from './subtitleSegment'

import { memcpyFromUint8Array } from '@libmedia/cheap'

import {
  AVFormat,
  AVSeekFlags,
  IOFlags,
  AVMediaType,
  AVCodecID,
  type AVPacket,
  type AVStream,
  avMalloc,
  addAVPacketData,
  errorType
} from '@libmedia/avutil'

import {
  ttml
} from '@libmedia/avutil/internal'

import { text } from '@libmedia/common'

import {
  IOError
} from '@libmedia/common/io'

export default class ITtmlFormat extends IFormat {

  public type: AVFormat = AVFormat.TTML

  private queue: {
    pts: int64
    duration: int64
    context: string
    region: string
    raw?: Uint8Array
    offset?: number
  }[]
  private index: int32
  private overlap = new SubtitleOverlap()

  constructor() {
    super()
  }

  public init(formatContext: AVIFormatContext): void {
    this.queue = []
  }

  private async readDocument(formatContext: AVIFormatContext) {
    const reader = formatContext.ioReader
    if (!reader.remainingLength()) {
      await reader.flush(1)
    }
    const segment = formatContext.subtitleSegmentAt?.(reader.getPos())
    if (formatContext.preserveSubtitleDocuments) {
      const raw = await readSubtitleDocument(formatContext, segment)
      const start = BigInt(segment?.startMs ?? 0)
      const duration = segment ? BigInt(segment.endMs) - start : 0n
      this.queue = [{ pts: start, duration, context: '', region: '', raw, offset: segment?.offsetMs ?? 0 }]
      this.index = 0
      return
    }
    const lines: string[] = []
    let size = 0
    while (true) {
      const line = await subtitleLine(formatContext, () => reader.error === IOError.END)
      size += line.length + 1
      if (size > 16 * 1024 * 1024) {
        throw Error('Oversized TTML document')
      }
      lines.push(line)
      if (/<\/tt\s*>/.test(line)) {
        break
      }
      if (segment?.until != null && reader.getPos() >= segment.until) {
        throw Error('Incomplete TTML document')
      }
    }
    const result = ttml.parse(lines.join('\n'))
    const shift = BigInt(segment?.offsetMs ?? 0)
    this.queue = result.queue.filter((cue) => {
      cue.pts += shift
      return !this.overlap.repeated(segment, cue.pts, cue.pts + cue.duration, cue.context, cue.region)
    })
    this.index = 0
    return result.head
  }

  public async readHeader(formatContext: AVIFormatContext): Promise<number> {
    const stream = formatContext.createStream()
    stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_TTML
    stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_SUBTITLE
    stream.timeBase.den = 1000
    stream.timeBase.num = 1

    let head: unknown
    if (formatContext.ioReader.flags & IOFlags.SLICE || !(formatContext.ioReader.flags & IOFlags.SEEKABLE)) {
      head = await this.readDocument(formatContext)
    }
    else {
      const fileSize = await formatContext.ioReader.fileSize()
      if (fileSize <= 0n || fileSize > 16n * 1024n * 1024n) {
        return errorType.DATA_INVALID
      }
      if (formatContext.preserveSubtitleDocuments) {
        const raw = await formatContext.ioReader.readBuffer(static_cast<int32>(fileSize))
        this.queue = [{ pts: 0n, duration: 0n, context: '', region: '', raw }]
      }
      else {
        const xml = await formatContext.ioReader.readString(static_cast<int32>(fileSize))
        const result = ttml.parse(xml)
        this.queue = result.queue
        head = result.head
      }
    }
    if (head) {
      const data = text.encode(JSON.stringify(head))
      stream.codecpar.extradata = avMalloc(data.length)
      memcpyFromUint8Array(stream.codecpar.extradata, data.length, data)
      stream.codecpar.extradataSize = data.length
    }
    this.index = 0
    return 0
  }

  public async readAVPacket(formatContext: AVIFormatContext, avpacket: pointer<AVPacket>): Promise<number> {

    if (formatContext.ioReader.flags & IOFlags.SLICE) {
      while (this.index >= this.queue.length) {
        await this.readDocument(formatContext)
      }
    }
    else if (!this.queue.length) {
      return errorType.DATA_INVALID
    }
    if (this.index >= this.queue.length) {
      return IOError.END
    }

    const stream = formatContext.streams.find((stream) => {
      return stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_SUBTITLE
    })

    const cue = this.queue[this.index++]

    avpacket.streamIndex = stream.index
    avpacket.timeBase.den = stream.timeBase.den
    avpacket.timeBase.num = stream.timeBase.num

    avpacket.dts = avpacket.pts = cue.pts
    avpacket.duration = cue.duration

    if (cue.offset) {
      mapDocumentTime(avpacket, cue.offset)
    }
    const buffer = cue.raw || text.encode(cue.context)
    const data: pointer<uint8> = avMalloc(buffer.length)
    memcpyFromUint8Array(data, buffer.length, buffer)
    addAVPacketData(avpacket, data, buffer.length)

    return 0
  }

  public async seek(formatContext: AVIFormatContext, stream: AVStream, timestamp: int64, flags: int32): Promise<int64> {
    if (flags & AVSeekFlags.BYTE) {
      return static_cast<int64>(errorType.FORMAT_NOT_SUPPORT)
    }
    if (flags & AVSeekFlags.TIMESTAMP && formatContext.ioReader.flags & IOFlags.SLICE) {
      await formatContext.ioReader.seek(timestamp, true)
      this.index = 0
      this.queue = []
      this.overlap = new SubtitleOverlap()
      return 0n
    }
    this.index = formatContext.preserveSubtitleDocuments ? 0
      : firstUnexpiredCue(this.queue, timestamp, (cue) => cue.pts + cue.duration)
    return 0n
  }

  public getAnalyzeStreamsCount(): number {
    return 1
  }
}
