/*
 * libmedia mpegts decoder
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

import type { MpegtsContext, MpegtsStreamContext } from './mpegts/type'
import createMpegtsContext from './mpegts/function/createMpegtsContext'
import * as impegts from './mpegts/impegts'
import * as mpegts from './mpegts/mpegts'
import handleSectionSlice from './mpegts/function/handleSectionSlice'
import parsePES from './mpegts/function/parsePES'
import { probeMLP, probeVC1 } from './mpegts/function/probePES'
import parsePESSlice from './mpegts/function/parsePESSlice'
import clearTSSliceQueue from './mpegts/function/clearTSSliceQueue'
import type { PES } from './mpegts/struct'
import { TSPacket, TSSliceQueue } from './mpegts/struct'
import IFormat from './IFormat'
import { teletextPages } from './mpegts/function/teletext'
import initStream, { getDescriptorListByPid, getStreamTypeByPid } from './mpegts/function/initStream'
import { AribCaptionAssembler, aribCaptionProfile } from './mpegts/function/arib'
import { CaptionWindow } from './mpegts/function/captionWindow'
import seekInBytes from '../function/seekInBytes'

import { memcpyFromUint8Array, mapSafeUint8Array, memcpy } from '@libmedia/cheap'

import {
  AVFormat,
  AVSeekFlags,
  IOFlags,
  AVMediaType,
  AVCodecID,
  AVStreamMetadataKey,
  AVDisposition,
  refAVPacket,
  type AVPacket,
  type AVStream,
  avMalloc,
  addAVPacketData,
  createAVPacket,
  AVPacketFlags,
  destroyAVPacket,
  getAVPacketData,
  getAVPacketSideData,
  NOPTS_VALUE_BIGINT,
  AVPacketSideDataType,
  deleteAVPacketSideData,
  avRescaleQ,
  errorType,
  nalu as nalusUtil
} from '@libmedia/avutil'

import {
  AV_MILLI_TIME_BASE_Q,
  aac,
  mp3,
  h264,
  hevc,
  vvc,
  opus,
  ac3,
  dts
} from '@libmedia/avutil/internal'

import {
  array,
  concatTypeArray,
  logger,
  is
} from '@libmedia/common'

import {
  IOError
} from '@libmedia/common/io'

export default class IMpegtsFormat extends IFormat {

  public type: AVFormat = AVFormat.MPEGTS

  private context: MpegtsContext

  private captions = new Map<number, { assembler: AribCaptionAssembler, channels: Map<number, AVStream> }>()
  private teletext = new Map<number, AVStream[]>()
  private captionPids = new Set<number>()
  private captionCounters = new Map<number, number>()
  private captionWindow?: CaptionWindow
  private captionClock = 0n

  private firstTSPacketPos: int64

  private cacheAVPacket: pointer<AVPacket>

  private cacheTSPacket: TSPacket[]

  constructor() {
    super()
    this.context = createMpegtsContext()
  }

  public init(formatContext: AVIFormatContext): void {
    if (formatContext.ioReader) {
      formatContext.ioReader.setEndian(true)
    }
    this.cacheAVPacket = nullptr
    this.cacheTSPacket = []
  }

  public async destroy(formatContext: AVIFormatContext) {
    this.teletext.clear()
    this.captions.clear()
    this.captionPids.clear()
    this.captionCounters.clear()
    this.captionWindow = undefined
    if (this.cacheAVPacket) {
      destroyAVPacket(this.cacheAVPacket)
      this.cacheAVPacket = nullptr
    }
    array.each(formatContext.streams, (stream) => {
      const streamContext = stream.privData as MpegtsStreamContext
      if (streamContext.filter) {
        streamContext.filter.destroy()
        streamContext.filter = null
      }
    })
    this.cacheTSPacket = []
  }

  public async readHeader(formatContext: AVIFormatContext): Promise<number> {
    try {

      let ret = 0

      let packetSize = await impegts.getPacketSize(formatContext.ioReader)

      if (!packetSize) {
        packetSize = mpegts.TS_PACKET_SIZE
      }

      this.context.tsPacketSize = packetSize

      // 码流可能存在一些非 ts packet 数据，跳过
      if (this.context.tsPacketSize !== mpegts.TS_DVHS_PACKET_SIZE
        && (await formatContext.ioReader.peekUint8() !== 0x47)
      ) {
        await this.syncTSPacket(formatContext, false)
      }

      const hasAllPMT = () => {
        let hasNotPmt = false
        this.context.pat.program2PmtPid.forEach((pmtPid, program) => {
          if (!this.context.program2Pmt.has(program)) {
            hasNotPmt = true
          }
        })
        return !hasNotPmt
      }

      while (!this.context.hasPAT || !hasAllPMT()) {
        const tsPacket = await impegts.parseTSPacket(formatContext.ioReader, this.context)

        if (!tsPacket.payload) {
          continue
        }

        if (tsPacket.pid === mpegts.TSPid.PAT
          || tsPacket.pid === mpegts.TSPid.SDT
          || [...this.context.pat.program2PmtPid.values()].includes(tsPacket.pid)
          || this.context.pmt.pid2StreamType.get(tsPacket.pid) === mpegts.TSStreamType.kSCTE35
        ) {
          handleSectionSlice(formatContext, tsPacket, this.context)
        }
        else {
          this.cacheTSPacket.push(tsPacket)
        }
      }

      if (!this.context.hasPAT || !this.context.hasPMT) {
        return errorType.DATA_INVALID
      }
      this.firstTSPacketPos = formatContext.ioReader.getPos()
      this.context.program2Pmt.forEach((pmt) => {
        pmt.pid2ESDescriptor.forEach((list, pid) => {
          if (aribCaptionProfile(pmt.pid2StreamType.get(pid), list) !== undefined
            || list.some((descriptor) => descriptor.tag === 0x59 || descriptor.tag === 0x56 || descriptor.tag === 0x46)) {
            this.captionPids.add(pid)
          }
        })
      })
      const flags = formatContext.ioReader.flags
      if (this.captionPids.size && (flags & IOFlags.SEEKABLE) && !(flags & IOFlags.SLICE)) {
        this.captionWindow = new CaptionWindow(this.context.tsPacketSize, this.captionPids)
      }

      this.context.pat.program2PmtPid.forEach((pid, programNumber) => {
        const program = formatContext.getProgramById(programNumber)
        if (program) {
          program.pmtPid = pid
          const pmt = this.context.program2Pmt.get(programNumber)
          if (pmt) {
            program.pmtVersion = pmt.versionNumber
            program.programNum = pmt.programNumber
            program.pcrPid = pmt.pcrPid
          }
        }
      })

      return ret
    }
    catch (error) {
      logger.error(error.message)
      return formatContext.ioReader.error
    }

  }

  private checkExtradata(avpacket: pointer<AVPacket>, stream: AVStream) {
    if (!stream.codecpar.extradata) {
      let element = getAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_NEW_EXTRADATA)
      if (!element) {
        return
      }
      stream.codecpar.extradata = avMalloc(element.size)
      memcpy(stream.codecpar.extradata, element.data, element.size)
      stream.codecpar.extradataSize = static_cast<int32>(element.size)
      deleteAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_NEW_EXTRADATA)

      if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_AAC) {
        aac.parseAVCodecParameters(stream, mapSafeUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)))
      }
      else if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_OPUS) {
        opus.parseAVCodecParameters(stream, mapSafeUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)))
      }
    }
  }

  private handlePES(formatContext: AVIFormatContext, avpacket: pointer<AVPacket>, pes: PES, stream: AVStream) {
    if (this.captionPids.size && pes.pts !== NOPTS_VALUE_BIGINT) {
      this.captionClock = pes.pts
    }

    if (pes.randomAccessIndicator || stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
      avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_KEY
    }

    const streamContext = stream.privData as MpegtsStreamContext
    if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_H264
      || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_H265
      || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_VVC
    ) {
      avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_H26X_ANNEXB
    }

    avpacket.streamIndex = stream.index
    avpacket.dts = pes.dts
    avpacket.pts = pes.pts
    avpacket.pos = pes.pos
    avpacket.timeBase.den = 90000
    avpacket.timeBase.num = 1
    avpacket.flags |= pes.flags

    if (stream.startTime === NOPTS_VALUE_BIGINT) {
      stream.startTime = avpacket.pts || avpacket.dts
    }

    const payload: pointer<uint8> = avMalloc(pes.payload.length)
    memcpyFromUint8Array(payload, pes.payload.length, pes.payload)
    addAVPacketData(avpacket, payload, pes.payload.length)

    if (streamContext.filter) {
      let ret = 0
      ret = streamContext.filter.sendAVPacket(avpacket)

      if (ret < 0) {
        logger.error('send avpacket to bsf failed')
        if (!this.context.ioEnd) {
          return IOError.AGAIN
        }
        return errorType.DATA_INVALID
      }

      ret = streamContext.filter.receiveAVPacket(avpacket)

      if (ret < 0) {
        logger.error('receive avpacket from bsf failed')
        if (!this.context.ioEnd) {
          return IOError.AGAIN
        }
        return errorType.DATA_INVALID
      }

      avpacket.timeBase.den = 90000
      avpacket.timeBase.num = 1
      avpacket.streamIndex = stream.index

      this.checkExtradata(avpacket, stream)

      while (true) {
        const avpacket = this.cacheAVPacket || createAVPacket()
        ret = streamContext.filter.receiveAVPacket(avpacket)
        if (ret === 0) {
          avpacket.timeBase.den = 90000
          avpacket.timeBase.num = 1
          avpacket.streamIndex = stream.index
          this.checkExtradata(avpacket, stream)
          formatContext.interval.packetBuffer.push(avpacket)
          this.cacheAVPacket = nullptr
        }
        else {
          this.cacheAVPacket = avpacket
          break
        }
      }
    }
    else {
      const streamType = this.context.pmt.pid2StreamType.get(streamContext.pid)
      if (streamType === mpegts.TSStreamType.AUDIO_MPEG1
        || streamType === mpegts.TSStreamType.AUDIO_MPEG2
      ) {
        avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_KEY

        const buffer = getAVPacketData(avpacket)

        const ver = (buffer[1] >>> 3) & 0x03
        const layer = (buffer[1] & 0x06) >> 1
        // const bitrateIndex = (buffer[2] & 0xF0) >>> 4
        const samplingFreqIndex = (buffer[2] & 0x0C) >>> 2

        const channelMode = (buffer[3] >>> 6) & 0x03

        const channelCount = channelMode !== 3 ? 2 : 1
        const profile = mp3.getProfileByLayer(layer)
        const sampleRate = mp3.getSampleRateByVersionIndex(ver, samplingFreqIndex)

        const hasNewExtraData = stream.codecpar.profile !== profile
          || stream.codecpar.sampleRate !== sampleRate
          || stream.codecpar.chLayout.nbChannels !== channelCount

        if (hasNewExtraData) {
          stream.codecpar.profile = profile
          stream.codecpar.sampleRate = sampleRate
          stream.codecpar.chLayout.nbChannels = channelCount
        }
      }
      else if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_H264) {
        if (!stream.codecpar.extradata) {
          const extradata = h264.generateAnnexbExtradata(getAVPacketData(avpacket))
          if (extradata) {
            stream.codecpar.extradata = avMalloc(extradata.length)
            memcpyFromUint8Array(stream.codecpar.extradata, extradata.length, extradata)
            stream.codecpar.extradataSize = extradata.length
            h264.parseAVCodecParameters(stream, extradata)
            avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_KEY
          }
        }
      }
      else if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_HEVC) {
        if (!stream.codecpar.extradata) {
          const extradata = hevc.generateAnnexbExtradata(getAVPacketData(avpacket))
          if (extradata) {
            stream.codecpar.extradata = avMalloc(extradata.length)
            memcpyFromUint8Array(stream.codecpar.extradata, extradata.length, extradata)
            stream.codecpar.extradataSize = extradata.length
            hevc.parseAVCodecParameters(stream, extradata)
            avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_KEY
          }
        }
      }
      else if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_VVC) {
        if (!stream.codecpar.extradata) {
          const extradata = vvc.generateAnnexbExtradata(getAVPacketData(avpacket))
          if (extradata) {
            stream.codecpar.extradata = avMalloc(extradata.length)
            memcpyFromUint8Array(stream.codecpar.extradata, extradata.length, extradata)
            stream.codecpar.extradataSize = extradata.length
            vvc.parseAVCodecParameters(stream, extradata)
            avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_KEY
          }
        }
      }
      else if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_AC3
        || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_EAC3
      ) {
        if (stream.codecpar.sampleRate <= 0) {
          const info = ac3.parseHeader(getAVPacketData(avpacket))
          if (!is.number(info)) {
            stream.codecpar.sampleRate = reinterpret_cast<int32>(info.sampleRate)
            stream.codecpar.chLayout.nbChannels = reinterpret_cast<int32>(info.channels)
          }
        }
      }
      else if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_DTS) {
        if (stream.codecpar.sampleRate <= 0) {
          const info = dts.parseHeader(getAVPacketData(avpacket))
          if (!is.number(info)) {
            stream.codecpar.sampleRate = reinterpret_cast<int32>(info.sampleRate)
            stream.codecpar.chLayout.nbChannels = reinterpret_cast<int32>(info.channels)
          }
        }
      }
      else if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_VC1) {
        if (probeVC1(stream, pes.payload)) {
          avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_KEY
        }
      }
      else if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_MLP
        || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_TRUEHD
      ) {
        probeMLP(stream, pes.payload)
      }
    }
    return 0
  }

  private openTeletext(formatContext: AVIFormatContext, stream: AVStream, pid: number) {
    const pages = teletextPages(getDescriptorListByPid(pid, this.context) || [])
    if (!pages.length) {
      // An index, programme listing or supplementary service is not a subtitle.
      stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_DATA
      stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_NONE
      return
    }
    const channels = pages.map((page, i) => {
      const track = i ? initStream(formatContext, pid, formatContext.createStream(), this.context) : stream
      track.metadata[AVStreamMetadataKey.LANGUAGE] = page.language
      track.metadata.teletextPage = page.page
      if (page.hearingImpaired) {
        track.disposition |= AVDisposition.HEARING_IMPAIRED
      }
      // Preserve the DVB selector and BCD page bytes in codec private data.
      track.codecpar.extradata = avMalloc(2)
      memcpyFromUint8Array(track.codecpar.extradata, 2, new Uint8Array([page.selector, page.bcd]))
      track.codecpar.extradataSize = 2
      return track
    })
    this.teletext.set(pid, channels)
  }

  private handleCaptions(formatContext: AVIFormatContext, avpacket: pointer<AVPacket>, pes: PES, stream: AVStream) {
    const pid = (stream.privData as MpegtsStreamContext).pid
    if (!this.captions.has(pid)) {
      this.captions.set(pid, { assembler: new AribCaptionAssembler(), channels: new Map() })
    }
    const { assembler, channels } = this.captions.get(pid)
    let emitted = false
    for (const group of assembler.read(pes.payload, pes)) {
      // The PMT describes a single PID. Language tags, not declaration order
      // or language names, select statements and identify logical tracks.
      if (group.languages) {
        for (const language of group.languages) {
          let channel = channels.get(language.tag)
          if (!channel) {
            channel = channels.size ? formatContext.createStream() : stream
            if (channel !== stream) {
              initStream(formatContext, pid, channel, this.context)
            }
            channels.set(language.tag, channel)
            // Bootstrap a decoder that is opened after a seek between two
            // periodic management broadcasts, including management DRCS.
            const header = new Uint8Array(2 + group.data.length)
            header[0] = language.tag
            header[1] = stream.codecpar.profile
            header.set(group.data, 2)
            channel.codecpar.extradata = avMalloc(header.length)
            memcpyFromUint8Array(channel.codecpar.extradata, header.length, header)
            channel.codecpar.extradataSize = header.length
          }
          channel.metadata[AVStreamMetadataKey.LANGUAGE] = language.language
        }
      }
      pes.payload = group.data
      // Asynchronous management broadcasts may omit the PES presentation
      // clock. Never expose the no-timestamp sentinel to the overlay.
      pes.pts = group.pts === NOPTS_VALUE_BIGINT ? this.captionClock : group.pts
      pes.dts = group.dts === NOPTS_VALUE_BIGINT ? pes.pts : group.dts
      pes.pos = group.pos
      for (const [tag, channel] of channels) {
        if (group.tag >= 0 && group.tag !== tag) {
          continue
        }
        const packet = emitted ? createAVPacket() : avpacket
        this.handlePES(formatContext, packet, pes, channel)
        if (emitted) {
          formatContext.interval.packetBuffer.push(packet)
        }
        emitted = true
      }
    }
    return emitted ? 0 : IOError.AGAIN
  }

  private parsePESSlice(formatContext: AVIFormatContext, avpacket: pointer<AVPacket>, queue: TSSliceQueue, stream: AVStream) {

    const streamContext = stream.privData as MpegtsStreamContext

    let pes = parsePESSlice(queue)

    let ret = parsePES(pes)

    clearTSSliceQueue(queue)

    if (ret || !pes.payload) {
      return IOError.AGAIN
    }

    if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_DVB_TELETEXT) {
      if (pes.pts === NOPTS_VALUE_BIGINT) {
        pes.pts = this.captionClock
      }
      if (pes.dts === NOPTS_VALUE_BIGINT) {
        pes.dts = pes.pts
      }
      const result = this.handlePES(formatContext, avpacket, pes, stream)
      if (result < 0) {
        return result
      }
      // A packet can carry several magazines and references to other pages.
      // Give each decoder the full service, sharing one immutable PES buffer.
      const channels = this.teletext.get(streamContext.pid)
      for (let i = 1; i < channels.length; i++) {
        const channel = channels[i]
        if (channel.startTime === NOPTS_VALUE_BIGINT) {
          channel.startTime = stream.startTime
        }
        const packet = createAVPacket()
        refAVPacket(packet, avpacket)
        packet.streamIndex = channel.index
        formatContext.interval.packetBuffer.push(packet)
      }
      return 0
    }

    if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_ARIB_CAPTION) {
      return this.handleCaptions(formatContext, avpacket, pes, stream)
    }

    if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_H264
      || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_H265
      || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_VVC
    ) {
      if (!streamContext.pendingPES && !this.context.ioEnd) {
        streamContext.pendingPES = pes
        return IOError.AGAIN
      }
      if (streamContext.pendingPES) {
        let offset = 0
        while (true) {
          const next = nalusUtil.getNextNaluStart(pes.payload, offset)
          if (next.offset >= 0) {
            offset = next.offset
            if (next.startCode === 4
              || next.startCode === 3
                && ((stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_H265
                    && (next.offset + 3 < pes.payload.length)
                    && (((pes.payload[next.offset + 3] >>> 1) & 0x3f) === hevc.HEVCNaluType.kSliceSEI_PREFIX
                      || ((pes.payload[next.offset + 3] >>> 1) & 0x3f) === hevc.HEVCNaluType.kSliceAUD
                    )
                )
                  || (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_VVC
                    && (next.offset + 4 < pes.payload.length)
                    && (((pes.payload[next.offset + 4] >>> 3) & 0x1f) === vvc.VVCNaluType.kPREFIX_SEI_NUT
                      || ((pes.payload[next.offset + 4] >>> 3) & 0x1f) === vvc.VVCNaluType.kAUD_NUT
                    )
                  )
                  || (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_H264
                    && (next.offset + 3 < pes.payload.length)
                    && (pes.payload[next.offset + 3] & 0x1f) === h264.H264NaluType.kSliceAUD
                  )
                )
            ) {
              break
            }
            offset += 3
          }
          else {
            offset = -1
            break
          }
        }
        if (offset >= 0) {
          if (offset > 0) {
            streamContext.pendingPES.payload = concatTypeArray(Uint8Array, [streamContext.pendingPES.payload, pes.payload.subarray(0, offset)])
            pes.payload = pes.payload.subarray(offset)
          }
          let pendingPES = streamContext.pendingPES
          streamContext.pendingPES = pes
          pes = pendingPES
        }
        else {
          streamContext.pendingPES.payload = concatTypeArray(Uint8Array, [streamContext.pendingPES.payload, pes.payload])
          if (this.context.ioEnd) {
            pes = streamContext.pendingPES
            streamContext.pendingPES = null
          }
          else {
            return IOError.AGAIN
          }
        }
      }
    }
    return this.handlePES(formatContext, avpacket, pes, stream)
  }

  public async readAVPacket(formatContext: AVIFormatContext, avpacket: pointer<AVPacket>): Promise<number> {
    if (this.context.ioEnd) {

      const end = () => {
        const stream = formatContext.streams.find((stream) => {
          return !!(stream.privData as MpegtsStreamContext).pendingPES
        })
        if (stream) {
          const context = stream.privData as MpegtsStreamContext
          const pes = context.pendingPES
          context.pendingPES = null
          return this.handlePES(formatContext, avpacket, pes, stream)
        }
        return IOError.END
      }

      if (!this.context.tsSliceQueueMap.size) {
        return end()
      }

      const it = this.context.tsSliceQueueMap.values()

      let queue: TSSliceQueue

      while (true) {
        const next = it.next()

        if (next.value && next.value.slices.length) {
          queue = next.value
          break
        }

        if (next.done) {
          break
        }
      }

      if (!queue) {
        return end()
      }

      const stream = formatContext.streams.find((stream) => {
        return (stream.privData as MpegtsStreamContext).pid === queue.pid
      })

      if (stream) {
        let ret = this.parsePESSlice(formatContext, avpacket, queue, stream)
        if (ret) {
          return this.readAVPacket(formatContext, avpacket)
        }
        return ret
      }
      else {
        clearTSSliceQueue(queue)
        return this.readAVPacket(formatContext, avpacket)
      }
    }
    else {
      try {
        while (true) {
          // 码流可能存在一些非 ts packet 数据，跳过
          if (this.context.tsPacketSize !== mpegts.TS_DVHS_PACKET_SIZE
            && (await formatContext.ioReader.peekUint8() !== 0x47)
          ) {
            // 将剩余缓冲区移动到头部，方便 syncTSPacket 往回 seek
            // m3u8 切片是不支持通过字节位置 seek 的
            try {
              await formatContext.ioReader.flush()
            }
            catch (e) {}
            await this.syncTSPacket(formatContext, false)
          }
          const tsPacket = this.cacheTSPacket.shift() || await impegts.parseTSPacket(formatContext.ioReader, this.context)
          const discontinuity = !!tsPacket.adaptationFieldInfo?.discontinuityIndicator
          this.captionWindow?.observe(tsPacket, discontinuity)
          if (this.captionPids.has(tsPacket.pid)) {
            const previous = this.captionCounters.get(tsPacket.pid)
            if (!discontinuity && tsPacket.payload && previous === tsPacket.continuityCounter) {
              continue
            }
            if (discontinuity || tsPacket.payload && previous !== undefined && ((previous + 1) & 15) !== tsPacket.continuityCounter) {
              this.context.tsSliceQueueMap.delete(tsPacket.pid)
              this.captions.get(tsPacket.pid)?.assembler.clear()
              this.captionCounters.delete(tsPacket.pid)
            }
            if (tsPacket.payload) {
              this.captionCounters.set(tsPacket.pid, tsPacket.continuityCounter)
            }
          }
          if (!tsPacket.payload) {
            continue
          }

          if (tsPacket.pid === mpegts.TSPid.PAT
            || tsPacket.pid === mpegts.TSPid.SDT
            || tsPacket.pid === this.context.currentPmtPid
            || this.context.pmt.pid2StreamType.get(tsPacket.pid) === mpegts.TSStreamType.kSCTE35
          ) {
            handleSectionSlice(formatContext, tsPacket, this.context)
            continue
          }

          const streamType = getStreamTypeByPid(tsPacket.pid, this.context)

          if (!streamType) {
            continue
          }

          let stream = formatContext.streams.find((stream) => {
            return (stream.privData as MpegtsStreamContext).pid === tsPacket.pid
          })

          if (!stream) {
            stream = formatContext.createStream()
            initStream(formatContext, tsPacket.pid, stream, this.context)
            if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_DVB_TELETEXT) {
              this.openTeletext(formatContext, stream, tsPacket.pid)
            }
          }

          let pesPacketLength = (tsPacket.payload[4] << 8) | tsPacket.payload[5]

          let pesSliceQueue = this.context.tsSliceQueueMap.get(tsPacket.pid)

          let packetGot = false

          if (pesSliceQueue) {
            if (pesSliceQueue.totalLength > 0 && tsPacket.payloadUnitStartIndicator) {
              const ret = this.parsePESSlice(formatContext, avpacket, pesSliceQueue, stream)
              if (ret < 0) {
                if (ret === IOError.AGAIN) {
                  pesSliceQueue.randomAccessIndicator = tsPacket.adaptationFieldInfo?.randomAccessIndicator ?? 0
                  pesSliceQueue.pos = tsPacket.pos
                  pesSliceQueue.pid = tsPacket.pid
                  pesSliceQueue.streamType = streamType
                  pesSliceQueue.expectedLength = pesPacketLength === 0 ? 0 : pesPacketLength + 6
                  pesSliceQueue.slices.push(tsPacket.payload)
                  pesSliceQueue.totalLength += tsPacket.payload.length
                  continue
                }
                return ret
              }
              packetGot = true
            }
          }
          else {
            if (!tsPacket.payloadUnitStartIndicator) {
              if (defined(ENABLE_LOG_TRACE)) {
                logger.trace('got ts packet before payload unit start indicator, ignore it')
              }
              continue
            }
            pesSliceQueue = new TSSliceQueue()
            this.context.tsSliceQueueMap.set(tsPacket.pid, pesSliceQueue)
          }

          if (tsPacket.payloadUnitStartIndicator) {
            pesSliceQueue.randomAccessIndicator = tsPacket.adaptationFieldInfo?.randomAccessIndicator ?? 0
            pesSliceQueue.pos = tsPacket.pos
            pesSliceQueue.pid = tsPacket.pid
            pesSliceQueue.streamType = streamType
            pesSliceQueue.expectedLength = pesPacketLength === 0 ? 0 : pesPacketLength + 6
          }

          pesSliceQueue.slices.push(tsPacket.payload)
          pesSliceQueue.totalLength += tsPacket.payload.length

          if (pesSliceQueue.expectedLength > 0 && pesSliceQueue.expectedLength === pesSliceQueue.totalLength) {
            const ret = this.parsePESSlice(formatContext, avpacket, pesSliceQueue, stream)
            if (ret < 0) {
              if (ret === IOError.AGAIN) {
                continue
              }
              return ret
            }
            packetGot = true
          }

          if (packetGot) {
            return 0
          }
        }
      }
      catch (error) {
        if (formatContext.ioReader.error === IOError.END && !this.context.ioEnd) {
          this.context.ioEnd = true
          return this.readAVPacket(formatContext, avpacket)
        }
        else if (formatContext.ioReader.error === IOError.END
          || formatContext.ioReader.error === IOError.ABORT
          || formatContext.ioReader.error === IOError.NETWORK_ERROR
        ) {
          return formatContext.ioReader.error
        }
        else {
          logger.error(`read packet error, ${error}`)
          return errorType.DATA_INVALID
        }
      }
    }
  }

  private async syncTSPacket(formatContext: AVIFormatContext, syncPES: boolean = true) {
    let pos: int64 = NOPTS_VALUE_BIGINT

    const analyzeCount = 5
    let count = 0

    while (true) {
      try {
        const byte = await formatContext.ioReader.readUint8()
        const adaptationFieldControl = ((await formatContext.ioReader.peekUint24()) >> 4) & 0x03
        const adaptationFieldLength = (await formatContext.ioReader.peekUint32()) & 0xff
        if (byte === 0x47
          && (adaptationFieldControl === 1
            || adaptationFieldControl === 2 && adaptationFieldLength === 183
            || adaptationFieldControl === 3 && adaptationFieldLength < 183
          )
        ) {
          if (this.context.tsPacketSize === mpegts.TS_DVHS_PACKET_SIZE) {
            pos = formatContext.ioReader.getPos() - 5n
          }
          else {
            pos = formatContext.ioReader.getPos() - 1n
          }
          // A short final segment can have fewer than five packets. Require
          // one complete candidate before accepting EOF as a sync boundary.
          count = 0
          if (pos < 0n) {
            continue
          }
          const prefix = this.context.tsPacketSize === mpegts.TS_DVHS_PACKET_SIZE ? 4 : 0
          await formatContext.ioReader.peekBuffer(this.context.tsPacketSize - prefix - 1)
          count = 1
          const now = formatContext.ioReader.getPos()
          while (count <= analyzeCount) {
            await formatContext.ioReader.skip(this.context.tsPacketSize - 1)

            const byte = await formatContext.ioReader.readUint8()
            const adaptationFieldControl = ((await formatContext.ioReader.peekUint24()) >> 4) & 0x03
            const adaptationFieldLength = (await formatContext.ioReader.peekUint32()) & 0xff
            if (byte === 0x47
              && (adaptationFieldControl === 1
                || adaptationFieldControl === 2 && adaptationFieldLength === 183
                || adaptationFieldControl === 3 && adaptationFieldLength < 183
              )
            ) {
              count++
            }
            else {
              break
            }
          }
          if (count < analyzeCount) {
            pos = NOPTS_VALUE_BIGINT
            count = 0
            await formatContext.ioReader.seek(now)
            continue
          }
          else {
            break
          }
        }
      }
      catch (error) {
        if (formatContext.ioReader.error !== IOError.END || count === 0) {
          pos = NOPTS_VALUE_BIGINT
        }
        break
      }
    }

    if (pos !== NOPTS_VALUE_BIGINT) {
      // 移动到 ts packet 的开始
      await formatContext.ioReader.seek(pos)
      if (syncPES) {
        while (true) {
          const tsPacket = await impegts.parseTSPacket(formatContext.ioReader, this.context)
          // 移动到下一个 pes 的开始
          if (tsPacket.payloadUnitStartIndicator) {
            // 返回到上一个 ts packet 的开始
            await formatContext.ioReader.seek(pos)
            formatContext.streams.forEach((stream) => {
              let pesSliceQueue = this.context.tsSliceQueueMap.get((stream.privData as MpegtsStreamContext).pid)
              if (pesSliceQueue) {
                clearTSSliceQueue(pesSliceQueue)
              }
              const streamContext = stream.privData as MpegtsStreamContext
              streamContext.pendingPES = null
              streamContext.vc1 = undefined
              if (streamContext.filter) {
                streamContext.filter.reset()
              }
            })
            break
          }
          pos = formatContext.ioReader.getPos()
        }
      }
    }
  }

  public async seek(
    formatContext: AVIFormatContext,
    stream: AVStream,
    timestamp: int64,
    flags: int32
  ): Promise<int64> {

    let now = formatContext.ioReader.getPos()

    this.context.tsSliceQueueMap.forEach((queue) => {
      if (queue.slices.length && queue.pos < now) {
        now = queue.pos
      }
    })
    formatContext.streams.forEach((stream) => {
      const streamContext = stream.privData as MpegtsStreamContext
      if (streamContext.pendingPES?.pos < now) {
        now = streamContext.pendingPES.pos
      }
    })

    this.cacheTSPacket.length = 0
    this.captionCounters.clear()
    this.captions.forEach((caption) => caption.assembler.clear())
    const end = async () => {
      this.captionClock = 0n
      this.captionCounters.clear()
      this.captions.forEach((caption) => caption.assembler.clear())
      this.context.tsSliceQueueMap.forEach((queue) => {
        clearTSSliceQueue(queue)
      })

      formatContext.streams.forEach((stream) => {
        const streamContext = stream.privData as MpegtsStreamContext
        streamContext.pendingPES = null
        streamContext.vc1 = undefined
        if (streamContext.filter) {
          streamContext.filter.reset()
        }
      })
      if (this.captionWindow && !(flags & (AVSeekFlags.TIMESTAMP | AVSeekFlags.ANY))) {
        const reader = formatContext.ioReader
        const packets = await this.captionWindow.before(reader, this.firstTSPacketPos, reader.getPos())
        // Feed only preceding subtitle payloads through normal PES decoding.
        // The first video/audio packet still starts at the selected keyframe.
        for (const packet of packets) {
          const transport = Object.assign(new TSPacket(), packet)
          transport.adaptationFieldInfo.discontinuityIndicator = packet.discontinuity ? 1 : 0
          this.cacheTSPacket.push(transport)
        }
      }
    }

    this.context.pmt.pid2StreamType.forEach((streamType, pid) => {
      this.context.tsSliceQueueMap.delete(pid)
    })

    // m3u8 使用时间戳去 seek
    if (flags & AVSeekFlags.TIMESTAMP) {
      const seekTime = avRescaleQ(timestamp, stream.timeBase, AV_MILLI_TIME_BASE_Q)
      await formatContext.ioReader.seek(seekTime, true)
      this.context.ioEnd = false
      await end()
      return 0n
    }

    if (flags & AVSeekFlags.BYTE) {

      const size = await formatContext.ioReader.fileSize()

      if (size <= 0n) {
        return static_cast<int64>(errorType.FORMAT_NOT_SUPPORT)
      }

      if (timestamp < 0n) {
        timestamp = 0n
      }
      else if (timestamp > size) {
        timestamp = size
      }
      await formatContext.ioReader.seek(timestamp)

      if (!(flags & AVSeekFlags.ANY)) {
        await this.syncTSPacket(formatContext)
      }

      this.context.ioEnd = false
      await end()
      return now
    }
    else {

      if (stream && stream.sampleIndexes.length) {
        let index = array.binarySearch(stream.sampleIndexes, (item) => {
          if (item.pts > timestamp) {
            return -1
          }
          return 1
        })
        if (index > 0 && avRescaleQ(timestamp - stream.sampleIndexes[index - 1].pts, stream.timeBase, AV_MILLI_TIME_BASE_Q) < 10000n) {
          logger.debug(`seek in sampleIndexes, found index: ${index}, pts: ${stream.sampleIndexes[index - 1].pts}, pos: ${stream.sampleIndexes[index - 1].pos}`)
          await formatContext.ioReader.seek(stream.sampleIndexes[index - 1].pos)
          this.context.ioEnd = false
          await end()
          return now
        }
      }

      logger.debug('not found any keyframe index, try to seek in bytes')

      let ret = await seekInBytes(
        formatContext,
        stream,
        timestamp,
        this.firstTSPacketPos,
        this.readAVPacket.bind(this),
        this.syncTSPacket.bind(this)
      )
      if (ret >= 0) {
        this.context.ioEnd = false
        await end()
      }
      return ret
    }
  }

  public getAnalyzeStreamsCount(): number {
    return this.context.pmt?.pid2StreamType.size ?? 1
  }
}
