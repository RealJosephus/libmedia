/*
 * libmedia vtt decoder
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
  addAVPacketSideData,
  AVStreamMetadataKey,
  AVPacketSideDataType,
  avRescaleQ,
  errorType
} from '@libmedia/avutil'

import {
  AV_MILLI_TIME_BASE_Q
} from '@libmedia/avutil/internal'

import {
  array,
  logger,
  time,
  text
} from '@libmedia/common'

import {
  IOError
} from '@libmedia/common/io'
import readBlock from './webvtt/readBlock'
import { discontinuityOffset, subtitleLine, SubtitleOverlap } from './subtitleSegment'
import { mapInlineTimes, timestampOffset } from './webvtt/cues'

export default class IWebVttFormat extends IFormat {

  public type: AVFormat = AVFormat.WEBVTT

  private queue: {
    identifier?: string
    options?: string
    startTs: int64
    endTs: int64
    context: string
    pos: int64
  }[]
  private index: int32
  private baseTs: int64
  private referenceTs?: bigint
  private nextSegment = false
  private segmentId?: string
  private overlap = new SubtitleOverlap()

  constructor() {
    super()
  }

  public init(formatContext: AVIFormatContext): void {
    this.queue = []
    this.baseTs = 0n
  }

  private async readChunk(formatContext: AVIFormatContext) {
    const reader = formatContext.ioReader
    if (formatContext.subtitleSegmentAt && !reader.remainingLength()) {
      await reader.flush(1)
    }
    const pos = reader.getPos()
    const segment = formatContext.subtitleSegmentAt?.(pos)
    if (this.nextSegment || segment?.id !== this.segmentId) {
      this.baseTs = BigInt(segment?.offsetMs ?? 0)
      this.nextSegment = false
      this.segmentId = segment?.id
    }
    const atEnd = () => reader.error === IOError.END
    const chunk = await readBlock(
      () => subtitleLine(formatContext, atEnd), atEnd,
      reader.flags & IOFlags.SLICE ? () => {
        this.nextSegment = true
      } : undefined
    )
    return { chunk, pos, segment }
  }

  private async readCue(formatContext: AVIFormatContext, styles: { style: string, pos: int64 }[]) {
    while (true) {
      const { chunk, pos, segment } = await this.readChunk(formatContext)

      if (chunk === '' || /^NOTE/.test(chunk) || chunk === 'WEBVTT') {
        continue
      }

      if (/^STYLE/.test(chunk)) {
        styles.push({
          style: chunk.replace(/STYLE[\s|\n]?/, ''),
          pos
        })
        continue
      }
      if (/^X-TIMESTAMP-MAP\s*=/mi.test(chunk) && !chunk.includes('-->')) {
        const reference = segment?.discontinuityMs ? BigInt(segment.startMs - segment.discontinuityMs) : this.referenceTs
        this.baseTs = (timestampOffset(chunk, reference) ?? 0n) + BigInt(segment?.offsetMs ?? 0)
        continue
      }

      const lines = chunk.split('\n')

      let identifier: string
      let options: string

      // identifier
      if (lines[0].indexOf('-->') === -1) {
        identifier = lines.shift().trim()
      }

      const timing = /^((?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{1,3})[ \t]+-->[ \t]+((?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{1,3})(?:[ \t]+(.*))?$/.exec(lines.shift()?.trim() || '')
      if (!timing) {
        continue
      }
      const start = time.hhColonDDColonSSDotMill2Int64(timing[1]) + this.baseTs
      const end = time.hhColonDDColonSSDotMill2Int64(timing[2]) + this.baseTs
      if (end <= start) {
        continue
      }
      this.referenceTs = start
      const shift = discontinuityOffset(segment, start, end)
      const startTs = start + shift, endTs = end + shift
      options = timing[3]
      const context = mapInlineTimes(lines.join('\n').trim(), this.baseTs + shift)

      if (!context || this.overlap.repeated(segment, startTs, endTs, context, options, identifier)) {
        continue
      }
      return {
        identifier,
        options,
        context,
        startTs,
        endTs,
        pos
      }
    }
  }

  public async readHeader(formatContext: AVIFormatContext): Promise<number> {

    const bom = await formatContext.ioReader.peekBuffer(3)

    if (bom[0] === 0xef && bom[1] === 0xbb && bom[2] === 0xbf) {
      await formatContext.ioReader.skip(3)
    }

    const signature = await formatContext.ioReader.peekString(6)
    if (signature !== 'WEBVTT') {
      logger.error('the file format is not vtt')
      return errorType.DATA_INVALID
    }

    const stream = formatContext.createStream()
    stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_WEBVTT
    stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_SUBTITLE
    stream.timeBase.den = 1000
    stream.timeBase.num = 1

    const header = await formatContext.ioReader.readLine()
    if (header.indexOf('-') > 0) {
      stream.metadata[AVStreamMetadataKey.TITLE] = header.split('-').pop().trim()
    }

    this.index = 0

    const styles: { style: string, pos: int64 }[] = []
    stream.metadata[AVStreamMetadataKey.STYLES] = styles
    // A live playlist can have many empty caption segments. Its signature
    // is enough to open the route without waiting for the first dialogue.
    if (formatContext.subtitleSegmentAt) {
      return 0
    }

    let lastStartTs = 0n

    try {
      while (true) {
        const cue = await this.readCue(formatContext, styles)
        stream.nbFrames++
        stream.duration = cue.endTs

        if (cue.startTs >= lastStartTs) {
          this.queue.push(cue)
          lastStartTs = cue.startTs
        }
        else {
          array.sortInsert(
            this.queue,
            cue,
            (a) => {
              if (a.startTs < cue.startTs) {
                return 1
              }
              else {
                return -1
              }
            }
          )
        }
        if (formatContext.ioReader.flags & IOFlags.SLICE) {
          break
        }
      }
    }
    catch (error) {}
    return 0
  }

  public async readAVPacket(formatContext: AVIFormatContext, avpacket: pointer<AVPacket>): Promise<number> {

    const stream = formatContext.streams.find((stream) => {
      return stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_SUBTITLE
    })

    if (formatContext.ioReader.flags & IOFlags.SLICE) {
      if (this.index >= this.queue.length) {
        const cue = await this.readCue(formatContext, stream.metadata[AVStreamMetadataKey.STYLES])
        if (this.queue.length) {
          const last = this.queue[this.queue.length - 1]
          // hls 的 字幕可能会重复
          if (last.startTs === cue.startTs
              && last.endTs === cue.endTs
              && last.context === cue.context
              && last.options === cue.options
              && last.identifier === cue.identifier
          ) {
            return this.readAVPacket(formatContext, avpacket)
          }
        }
        // A sliced source seeks by reopening a segment. Only the most
        // recent display is needed for overlap detection between slices.
        if (this.index) {
          this.queue.length = 0
          this.index = 0
        }
        this.queue.push(cue)
        stream.nbFrames++
        stream.duration = cue.endTs
      }
    }
    else {
      if (!this.queue.length) {
        return errorType.DATA_INVALID
      }
      if (this.index >= this.queue.length) {
        return IOError.END
      }
    }

    const cue = this.queue[this.index++]

    avpacket.streamIndex = stream.index
    avpacket.timeBase.den = stream.timeBase.den
    avpacket.timeBase.num = stream.timeBase.num

    avpacket.dts = avpacket.pts = cue.startTs
    avpacket.duration = cue.endTs - cue.startTs

    if (cue.identifier) {
      const buffer = text.encode(cue.identifier)
      const data = avMalloc(buffer.length)
      memcpyFromUint8Array(data, buffer.length, buffer)
      addAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_WEBVTT_IDENTIFIER, data, buffer.length)
    }
    if (cue.options) {
      const buffer = text.encode(cue.options)
      const data = avMalloc(buffer.length)
      memcpyFromUint8Array(data, buffer.length, buffer)
      addAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_WEBVTT_SETTINGS, data, buffer.length)
    }
    const buffer = text.encode(cue.context)
    const data: pointer<uint8> = avMalloc(buffer.length)
    memcpyFromUint8Array(data, buffer.length, buffer)
    addAVPacketData(avpacket, data, buffer.length)

    return 0
  }

  public async seek(formatContext: AVIFormatContext, stream: AVStream, timestamp: int64, flags: int32): Promise<int64> {
    if (flags & AVSeekFlags.BYTE) {
      return static_cast<int64>(errorType.FORMAT_NOT_SUPPORT)
    }
    if (flags & AVSeekFlags.TIMESTAMP && (formatContext.ioReader.flags & IOFlags.SLICE)) {
      const seekTime = avRescaleQ(timestamp, stream.timeBase, AV_MILLI_TIME_BASE_Q)
      await formatContext.ioReader.seek(seekTime, true)
      this.queue.length = 0
      this.baseTs = 0n
      this.nextSegment = false
      this.referenceTs = seekTime
      this.segmentId = undefined
      this.overlap = new SubtitleOverlap()
      this.index = 0
      return 0n
    }
    this.index = firstUnexpiredCue(this.queue, timestamp, (cue) => cue.endTs)
    return 0n
  }

  public getAnalyzeStreamsCount(): number {
    return 1
  }
}
