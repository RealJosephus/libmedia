/*
 * libmedia matroska decoder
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
import { isFontAttachment, restoreNonFontAttachments } from './matroska/attachmentData'
import { matroskaAssDialogue, matroskaAssHeader } from './matroska/assDialogue'
import { contentEncodings, decodeContentData, mediaBlockLimit, subtitleBlockLimit } from './matroska/subtitleCompression'
import { subtitlesAtSeek, type IndexedSubtitle } from './matroska/subtitleCues'
import { webmCue, mapInlineTimes } from './webvtt/cues'
import writePayload from './webvtt/writePayload'
import { EBMLId, MATROSKABlockAddIdType, MATROSKALacingMode, MATROSKATrackType, MkvImageMime2CodecId, MkvTag2CodecId, WebmTag2CodecId } from './matroska/matroska'
import type { Additions, Cluster, ClusterIndex, MatroskaContext, TrackEntry } from './matroska/type'
import { EbmlSyntaxAttachments, EbmlSyntaxBlockGroup, EbmlSyntaxChapters, EbmlSyntaxCues, EbmlSyntaxHeadSeek,
  EbmlSyntaxHeader, EbmlSyntaxInfo, EbmlSyntaxTags, EbmlSyntaxTracks, parseEbmlSyntax, readEbmlId, readVInt, readVInt64,
  readUint, readVSint
} from './matroska/imatroska'

import findStreamByTrackUid from './matroska/function/findStreamByTrackUid'
import findStreamByTrackNumber from './matroska/function/findStreamByTrackNumber'
import * as riff from './riff/riff'
import * as isomTags from './isom/tags'

import { memcpyFromUint8Array, mapUint8Array } from '@libmedia/cheap'
import { alacDecoderConfig } from './isom/alac'

import {
  AVDisposition,
  AVFormat,
  AVSeekFlags,
  IOFlags,
  AVMediaType,
  AVCodecID,
  type AVPacket,
  type AVStream,
  avMalloc,
  avFree,
  createAVPacket,
  destroyAVPacket,
  unrefAVPacket,
  serializeAVPacket,
  type AVPacketSerialize,
  getAVPacketData,
  getVideoCodec,
  addAVPacketData,
  addAVPacketSideData,
  AVPacketFlags,
  AVStreamMetadataKey,
  AVCodecParameterFlags,
  NOPTS_VALUE_BIGINT,
  AVPacketSideDataType,
  avRescaleQ,
  errorType,
  nalu as naluUtil,
  intwrite,
  addSideData,
  AVDOVIDecoderConfigurationRecord
} from '@libmedia/avutil'

import {
  AV_MILLI_TIME_BASE_Q,
  AV_TIME_BASE,
  AV_TIME_BASE_Q,
  mp3,
  h264,
  hevc,
  vvc,
  aac,
  av1,
  vp9,
  vp8,
  flac,
  opus
} from '@libmedia/avutil/internal'

import {
  array,
  concatTypeArray,
  logger,
  is,
  object,
  text
} from '@libmedia/common'

import {
  BufferReader
} from '@libmedia/common/io'
import { parseDVDecoderConfigurationRecord } from './isom/dovi'
import { opusBlockStart, opusDiscard } from './matroska/opusTiming'
import { CuePackets } from './matroska/cuePackets'

export interface IMatroskaFormatOptions {
  deferFontAttachments?: boolean
  collectCuePreviews?: boolean
}

export default class IMatroskaFormat extends IFormat {

  public type: AVFormat = AVFormat.MATROSKA

  private context: MatroskaContext
  private subtitleResume = -1n
  private seekSubtitles: IndexedSubtitle[] = []
  private preparedSubtitles = new Map<IndexedSubtitle, Cluster>()
  private subtitleDelays = new Map<number, bigint>()
  private nextOpusSample = new Map<number, bigint>()
  private clusterEnd = -1n
  private beforeTimestamp: Cluster[] = []

  public setSubtitleDelays(delays: [number, number][]) {
    this.subtitleDelays.clear()
    for (const [index, delay] of delays) {
      this.subtitleDelays.set(index, BigInt(delay) * 1000000n / BigInt(this.context.info.timestampScale))
    }
  }
  private previewPackets?: CuePackets
  private videoKeyClusters = new Map<number, Map<int64, int64>>()

  private blockReader: BufferReader

  constructor(private options: IMatroskaFormatOptions = {}) {
    super()
  }

  public videoCueIndex(stream: AVStream, fileSize: number) {
    const track = stream.privData as TrackEntry
    if (stream.codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_VIDEO || !track?.number
      || track.encodings || track.codecDelay || (track.timeScale && track.timeScale !== 1)
      || !Number.isSafeInteger(fileSize) || fileSize <= 0 || !this.context.cues?.entry?.length) {
      return
    }
    const timestampScaleNs = this.context.info?.timestampScale || 1000000
    const cues = []
    for (const point of this.context.cues.entry) {
      const position = point.pos?.find((p) => p.track === track.number)
      if (position?.pos == null) {
        continue
      }
      const clusterOffset = Number(this.context.segmentStart + position.pos)
      if (!Number.isSafeInteger(clusterOffset) || clusterOffset < 0 || clusterOffset >= fileSize) {
        continue
      }
      cues.push({ trackNumber: track.number, clusterOffset, timeSeconds: Number(point.time || 0n) * timestampScaleNs / 1e9,
        relativePosition: position.relative == null ? undefined : Number(position.relative) })
    }
    if (!cues.length || stream.codecpar.extradataSize > 512 * 1024) {
      return
    }
    const description = stream.codecpar.extradata && !(stream.codecpar.flags & AVCodecParameterFlags.AV_CODECPAR_FLAG_H26X_ANNEXB)
      ? mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)).slice() : undefined
    return { fileSize, trackNumber: track.number, timestampScaleNs,
      cues: cues.sort((a, b) => a.timeSeconds - b.timeSeconds),
      config: { codec: getVideoCodec(addressof(stream.codecpar)), description,
        codedWidth: stream.codecpar.width, codedHeight: stream.codecpar.height } }
  }

  public bufferedCuePacket(streamIndex: number, timeSeconds: number, clusterOffset: number, relativePosition?: number) {
    const cluster = BigInt(clusterOffset)
    return this.previewPackets?.find(streamIndex, timeSeconds, cluster, relativePosition)
      ?? (this.context.clusterIndexesPosMap.has(cluster) ? 'buffered' : undefined)
  }

  public init(formatContext: AVIFormatContext): void {
    this.clusterEnd = -1n
    this.beforeTimestamp.length = 0
    this.videoKeyClusters.clear()
    this.previewPackets = undefined
    if (formatContext.ioReader) {
      formatContext.ioReader.setEndian(true)
    }
    const context: MatroskaContext = {
      isLive: true,
      deferFontAttachments: !!this.options.deferFontAttachments && !!(formatContext.ioReader.flags & IOFlags.SEEKABLE),
      firstCluster: -1n,
      segmentStart: -1n,
      header: {
        version: 0,
        readVersion: 0,
        maxIdLength: 4,
        maxSizeLength: 8,
        docType: '',
        docTypeVersion: 0,
        docTypeReadVersion: 0
      },
      seekHead: null,
      info: null,
      tracks: null,
      attachments: null,
      chapters: null,
      cues: null,
      tags: null,

      maxPts: NOPTS_VALUE_BIGINT,
      currentCluster: {
        timeCode: -1n,
        pos: -1n
      },
      clusterIndexes: [],
      clusterIndexesPosMap: new Map(),
      isCuesLoaded: false
    }
    formatContext.privateData = this.context = context
  }

  private analyzeStreams(formatContext: AVIFormatContext) {

    let duration = NOPTS_VALUE_BIGINT

    const tag2CodecId = this.context.header.docType === 'webm' ? WebmTag2CodecId : MkvTag2CodecId

    if (this.context.tracks) {
      array.each(this.context.tracks.entry, (track) => {
        const stream = formatContext.createStream()
        stream.privData = track
        stream.codecpar.codecId = tag2CodecId[track.codecId] || AVCodecID.AV_CODEC_ID_NONE
        switch (track.type) {
          case MATROSKATrackType.AUDIO:
            stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_AUDIO
            break
          case MATROSKATrackType.VIDEO:
            stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_VIDEO
            stream.codecpar.flags |= AVCodecParameterFlags.AV_CODECPAR_FLAG_NO_DTS
            break
          case MATROSKATrackType.SUBTITLE:
            stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_SUBTITLE
            break
          default:
            stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_UNKNOWN
        }

        if (track.language) {
          stream.metadata[AVStreamMetadataKey.LANGUAGE] = track.language
        }
        if (track.name) {
          stream.metadata[AVStreamMetadataKey.TITLE] = track.name
        }

        if (track.audio) {
          if (track.codecName === 'A_PCM/FLOAT/IEEE') {
            if (track.audio.bitDepth === 64) {
              stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_PCM_F64LE
            }
            else if (track.audio.bitDepth === 32) {
              stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_PCM_F32LE
            }
          }
          else if (track.codecName === 'A_PCM/INT/BIG') {
            if (track.audio.bitDepth === 16) {
              stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_PCM_S16BE
            }
            else if (track.audio.bitDepth === 24) {
              stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_PCM_S24BE
            }
            else if (track.audio.bitDepth === 32) {
              stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_PCM_S32BE
            }
          }
          else if (track.codecName === 'A_PCM/INT/LIT') {
            if (track.audio.bitDepth === 8) {
              stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_PCM_U8
            }
            else if (track.audio.bitDepth === 16) {
              stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_PCM_S16LE
            }
            else if (track.audio.bitDepth === 24) {
              stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_PCM_S24LE
            }
            else if (track.audio.bitDepth === 32) {
              stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_PCM_S32LE
            }
          }

          stream.codecpar.chLayout.nbChannels = track.audio.channels
          stream.codecpar.sampleRate = static_cast<int32>(track.audio.sampleRate)
          stream.codecpar.bitsPerCodedSample = track.audio.bitDepth
        }
        else if (track.video) {
          stream.codecpar.width = track.video.pixelWidth
          stream.codecpar.height = track.video.pixelHeight
          if (track.video.color) {
            if (is.number(track.video.color.primaries)) {
              stream.codecpar.colorPrimaries = track.video.color.primaries
            }
            if (is.number(track.video.color.transferCharacteristics)) {
              stream.codecpar.colorTrc = track.video.color.transferCharacteristics
            }
            if (is.number(track.video.color.range)) {
              stream.codecpar.colorRange = track.video.color.range
            }
            if (is.number(track.video.color.matrixCoefficients)) {
              stream.codecpar.colorSpace = track.video.color.matrixCoefficients
            }
          }
        }

        let extradataOffset = 0

        if (track.codecId === 'V_MS/VFW/FOURCC' && track.codecPrivate?.size >= 40) {
          stream.codecpar.bitsPerCodedSample = (track.codecPrivate.data[15] << 8) | track.codecPrivate.data[14]
          stream.codecpar.codecTag = (track.codecPrivate.data[19] << 24) | (track.codecPrivate.data[18] << 16)
            | (track.codecPrivate.data[17] << 8) | track.codecPrivate.data[16]

          stream.codecpar.codecId = riff.codecBmpTags[stream.codecpar.codecTag] || AVCodecID.AV_CODEC_ID_NONE

          if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_NONE) {
            stream.codecpar.codecId = isomTags.IsomVideoTags[stream.codecpar.codecTag] || AVCodecID.AV_CODEC_ID_NONE
          }
          extradataOffset = 40
        }
        else if (track.codecId === 'V_QUICKTIME' && track.codecPrivate?.size >= 21) {
          const tags = stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO ? isomTags.IsomAudioTags : isomTags.IsomVideoTags
          stream.codecpar.codecTag = (track.codecPrivate.data[3] << 24) | (track.codecPrivate.data[2] << 16)
          | (track.codecPrivate.data[1] << 8) | track.codecPrivate.data[0]

          let codecId = tags[stream.codecpar.codecTag]
          if (codecId) {
            const data = new Uint8Array(4)
            const size = static_cast<int32>(track.codecPrivate.size)
            data[0] = (size >>> 24) & 0xff
            data[1] = (size >>> 16) & 0xff
            data[2] = (size >>> 8) & 0xff
            data[3] = size & 0xff
            track.codecPrivate.size += 4n
            track.codecPrivate.data = concatTypeArray(Uint8Array, [data, track.codecPrivate.data])
          }
          else {
            stream.codecpar.codecTag = (track.codecPrivate.data[7] << 24) | (track.codecPrivate.data[6] << 16)
              | (track.codecPrivate.data[5] << 8) | track.codecPrivate.data[4]
            codecId = tags[stream.codecpar.codecTag]
          }
          stream.codecpar.codecId = codecId || AVCodecID.AV_CODEC_ID_NONE
        }

        const styledSubtitle = stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_SSA || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_ASS
        if (styledSubtitle || (track.codecPrivate?.data && track.codecPrivate.size > static_cast<int64>(extradataOffset))) {
          let codecPrivateData = track.codecPrivate?.data?.subarray(extradataOffset) ?? new Uint8Array()
          if (styledSubtitle) {
            const { ssa, header } = matroskaAssHeader(text.decode(codecPrivateData), track.codecId)
            track.ass = { ssa }
            codecPrivateData = text.encode(header)
          }

          if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_ALAC) {
            codecPrivateData = alacDecoderConfig(codecPrivateData)
          }
          stream.codecpar.extradataSize = codecPrivateData.length
          stream.codecpar.extradata = avMalloc(codecPrivateData.length)
          memcpyFromUint8Array(stream.codecpar.extradata, codecPrivateData.length, codecPrivateData)

          if (stream.codecpar.extradata) {
            switch (stream.codecpar.codecId) {
              case AVCodecID.AV_CODEC_ID_H264: {
                const extradata = mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize))
                h264.parseAVCodecParameters(stream, extradata)
                if (naluUtil.isAnnexb(extradata)) {
                  stream.codecpar.flags |= AVCodecParameterFlags.AV_CODECPAR_FLAG_H26X_ANNEXB
                }
                break
              }
              case AVCodecID.AV_CODEC_ID_HEVC: {
                const extradata = mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize))
                hevc.parseAVCodecParameters(stream, extradata)
                if (naluUtil.isAnnexb(extradata)) {
                  stream.codecpar.flags |= AVCodecParameterFlags.AV_CODECPAR_FLAG_H26X_ANNEXB
                }
                break
              }
              case AVCodecID.AV_CODEC_ID_VVC: {
                const extradata = mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize))
                vvc.parseAVCodecParameters(stream, extradata)
                if (naluUtil.isAnnexb(extradata)) {
                  stream.codecpar.flags |= AVCodecParameterFlags.AV_CODECPAR_FLAG_H26X_ANNEXB
                }
                break
              }
              case AVCodecID.AV_CODEC_ID_AV1:
                av1.parseAVCodecParameters(stream, mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)))
                break
              case AVCodecID.AV_CODEC_ID_VP8:
                vp8.parseAVCodecParameters(stream, mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)))
                break
              case AVCodecID.AV_CODEC_ID_VP9:
                vp9.parseAVCodecParameters(stream, mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)))
                break
              case AVCodecID.AV_CODEC_ID_AAC:
                aac.parseAVCodecParameters(stream, mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)))
                break
              case AVCodecID.AV_CODEC_ID_MP3:
                mp3.parseAVCodecParameters(stream, mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)))
                break
              case AVCodecID.AV_CODEC_ID_OPUS:
                opus.parseAVCodecParameters(stream, mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)))
                break
              case AVCodecID.AV_CODEC_ID_FLAC: {
                if (stream.codecpar.extradataSize > flac.FLAC_STREAMINFO_SIZE) {
                  const bufferReader = new BufferReader(mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)))
                  if (bufferReader.readString(4) === 'fLaC') {
                    while (bufferReader.remainingSize()) {
                      const blockHeader = bufferReader.readUint8()
                      const blockLen = bufferReader.readUint24()
                      const blockType = blockHeader & (~0x80)
                      if (blockType === flac.FlacMetadataType.FLAC_METADATA_TYPE_STREAMINFO) {
                        const extradata = bufferReader.readBuffer(blockLen)
                        avFree(stream.codecpar.extradata)
                        stream.codecpar.extradata = avMalloc(extradata.length)
                        stream.codecpar.extradataSize = extradata.length
                        memcpyFromUint8Array(stream.codecpar.extradata, extradata.length, extradata)
                        break
                      }
                      bufferReader.skip(blockType)
                    }
                  }
                }
                if (stream.codecpar.extradataSize === flac.FLAC_STREAMINFO_SIZE) {
                  flac.parseAVCodecParameters(stream, mapUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize)))
                }
              }
            }
          }
          else {

            let extradata: Uint8Array

            switch (stream.codecpar.codecId) {
              case AVCodecID.AV_CODEC_ID_AAC:
                extradata = aac.avCodecParameters2Extradata(stream.codecpar)
                break
            }
            if (extradata) {
              stream.codecpar.extradataSize = extradata.length
              stream.codecpar.extradata = avMalloc(reinterpret_cast<size>(stream.codecpar.extradataSize))
              memcpyFromUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize), extradata)
            }
          }
        }

        if (this.context.info) {
          stream.timeBase.num = 1
          if (this.context.info.timestampScale) {
            stream.timeBase.den = static_cast<int32>((AV_TIME_BASE * 1000) / this.context.info.timestampScale)
          }
          else {
            stream.timeBase.den = 1000
            this.context.info.timestampScale = AV_TIME_BASE
          }
          if (this.context.info.duration) {
            stream.duration = static_cast<int64>(this.context.info.duration)
          }
          if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_OPUS) {
            // OpusHead's sample rate describes the original input. Timing,
            // pre-skip and packet lengths always use the decoded 48 kHz clock.
            stream.timeBase.den = stream.codecpar.sampleRate = 48000
            if (this.context.info.duration) {
              stream.duration = BigInt(Math.round(Number(this.context.info.duration) * this.context.info.timestampScale * 48000 / 1e9))
            }
          }
        }

        if (track.default == null || track.default) {
          stream.disposition |= AVDisposition.DEFAULT
        }
        if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_WEBVTT) {
          if (track.codecId === 'D_WEBVTT/CAPTIONS') {
            stream.disposition |= AVDisposition.CAPTIONS
          }
          else if (track.codecId === 'D_WEBVTT/DESCRIPTIONS') {
            stream.disposition != AVDisposition.DESCRIPTIONS
          }
          else if (track.codecId === 'D_WEBVTT/METADATA') {
            stream.disposition != AVDisposition.METADATA
          }
        }

        if (track.blockAdditionMappings) {
          array.each(track.blockAdditionMappings, (addition) => {
            switch (addition.type) {
              case MATROSKABlockAddIdType.DVCC:
              case MATROSKABlockAddIdType.DVVC: {
                const dovi = parseDVDecoderConfigurationRecord(addition.extradata.data)
                addSideData(
                  addressof(stream.codecpar.codedSideData),
                  addressof(stream.codecpar.nbCodedSideData),
                  AVPacketSideDataType.AV_PKT_DATA_DOVI_CONF,
                  addressof(dovi),
                  sizeof(AVDOVIDecoderConfigurationRecord)
                )
              }
            }
          })
        }
      })
    }

    if (this.context.attachments) {
      array.each(this.context.attachments.entry, (attachment) => {
        const stream = formatContext.createStream()
        stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_ATTACHMENT
        stream.privData = attachment
        if (attachment.name) {
          stream.metadata[AVStreamMetadataKey.TITLE] = attachment.name
        }
        if (attachment.mime) {
          stream.metadata[AVStreamMetadataKey.MIME] = attachment.mime
        }
        if (attachment.description) {
          stream.metadata[AVStreamMetadataKey.DESCRIPTION] = attachment.description
        }
        if (attachment.data && isFontAttachment(attachment)) {
          stream.metadata.attachmentOffset = attachment.data.pos.toString()
          stream.metadata.attachmentLength = attachment.data.size.toString()
        }
        if (attachment.data?.data) {
          if (MkvImageMime2CodecId[attachment.mime]) {
            stream.codecpar.codecId = MkvImageMime2CodecId[attachment.mime]
            stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_VIDEO
            stream.disposition |= AVDisposition.ATTACHED_PIC
            stream.attachedPic = createAVPacket()
            stream.attachedPic.streamIndex = stream.index
            const data: pointer<uint8> = avMalloc(static_cast<size>(attachment.data.size))
            memcpyFromUint8Array(data, static_cast<size>(attachment.data.size), attachment.data.data)
            addAVPacketData(stream.attachedPic, data, static_cast<int32>(attachment.data.size))
            stream.attachedPic.flags |= AVPacketFlags.AV_PKT_FLAG_KEY
          }
          else {
            stream.codecpar.extradataSize = static_cast<int32>(attachment.data.size)
            stream.codecpar.extradata = avMalloc(reinterpret_cast<size>(stream.codecpar.extradataSize))
            memcpyFromUint8Array(stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize), attachment.data.data)
          }
        }
      })
    }

    if (this.context.tags) {
      array.each(this.context.tags.entry, (tag) => {
        if (tag.tag) {
          tag.tag.forEach((t) => {
            const key = t.name
            let value: any = t.string
            if (tag.target) {
              if (key === 'DURATION') {
                let time = t.string.replaceAll('\x00', '').split('.')
                let f = time[0].split(':')

                value = BigInt(+f[0]) * BigInt(1000000 * 60 * 60)
                  + BigInt(+f[1]) * BigInt(1000000 * 60)
                  + BigInt(+f[2]) * 1000000n
                  + (BigInt(+time[1]) / 1000n)
              }

              if (tag.target.chapterUid) {
                for (let i = 0; i < formatContext.chapters.length; i++) {
                  const chapter = formatContext.chapters[i]
                  if (chapter.id === tag.target.chapterUid) {
                    chapter.metadata[key] = value
                  }
                }
              }
              else if (tag.target.trackUid || tag.target.attachUid) {
                const stream = findStreamByTrackUid(formatContext.streams, tag.target.trackUid || tag.target.attachUid)
                if (stream) {
                  if (key === 'DURATION') {
                    stream.duration = avRescaleQ(value, AV_TIME_BASE_Q, stream.timeBase)
                    if (value > duration) {
                      duration = value
                    }
                  }
                  else {
                    stream.metadata[key] = value
                  }
                }
              }
              else {
                formatContext.metadata[key] = value
              }
            }
            else {
              formatContext.metadata[key] = value
            }
          })
        }
      })
    }

    if (this.context.info) {
      if (this.context.info.muxingApp) {
        formatContext.metadata[AVStreamMetadataKey.ENCODER] = this.context.info.muxingApp
      }
      if (this.context.info.title) {
        formatContext.metadata[AVStreamMetadataKey.TITLE] = this.context.info.title
      }
      if (this.context.info.dateUTC?.data?.byteLength === 8) {
        const view = new DataView(this.context.info.dateUTC.data.buffer)
        // Convert to seconds and adjust by number of seconds between 2001-01-01 and Epoch
        const ts = view.getBigUint64(0) / 1000000n + 978307200000n
        formatContext.metadata[AVStreamMetadataKey.CREATION_TIME] = (new Date(Number(ts))).toISOString()
      }
    }

    if (this.context.chapters) {
      array.each(this.context.chapters.entry, (chapter) => {
        const atom = chapter.atom
        if (atom) {
          array.each(atom, (item) => {
            formatContext.chapters.push({
              id: item.uid,
              start: item.start ?? NOPTS_VALUE_BIGINT,
              end: item.end ?? NOPTS_VALUE_BIGINT,
              timeBase: {
                num: 1,
                den: 1000000000
              },
              metadata: {
                [AVStreamMetadataKey.TITLE]: item.display?.title || '',
                [AVStreamMetadataKey.LANGUAGE]: item.display?.language || ''
              }
            })
          })
        }
      })
      if (formatContext.chapters.length) {
        for (let i = 0; i < formatContext.chapters.length - 1; i++) {
          if (formatContext.chapters[i].end === NOPTS_VALUE_BIGINT) {
            formatContext.chapters[i].end = formatContext.chapters[i + 1].start
          }
        }
        if (formatContext.chapters[formatContext.chapters.length - 1].end === NOPTS_VALUE_BIGINT) {
          formatContext.chapters[formatContext.chapters.length - 1].end = avRescaleQ(
            duration,
            AV_TIME_BASE_Q,
            formatContext.chapters[formatContext.chapters.length - 1].timeBase
          )
        }
      }
    }
  }

  public async readHeader(formatContext: AVIFormatContext): Promise<number> {
    const magic = await readEbmlId(formatContext, this.context.header.maxIdLength)
    if (magic !== EBMLId.HEADER) {
      logger.error('not matroska format')
      return errorType.DATA_INVALID
    }

    const headerSize = await readVInt64(formatContext.ioReader, this.context.header.maxSizeLength)
    this.context.header = object.extend(this.context.header, await parseEbmlSyntax(formatContext, headerSize, EbmlSyntaxHeader))

    const segmentId = await readEbmlId(formatContext, this.context.header.maxIdLength)
    if (segmentId !== EBMLId.SEGMENT) {
      logger.error('not matroska format')
      return errorType.DATA_INVALID
    }

    const segmentSize = await readVInt64(formatContext.ioReader, this.context.header.maxSizeLength)

    this.context.segmentStart = formatContext.ioReader.getPos()
    const segmentEndPos = formatContext.ioReader.getPos() + segmentSize

    const readTopLevelEbml: Set<EBMLId> = new Set()
    // positions already read, a seek head entry is followed once whatever id it tells
    const readTopLevelPos: Set<int64> = new Set()

    let hasTracks = false
    let hasCluster = false

    while (formatContext.ioReader.getPos() < segmentEndPos || !hasTracks || !hasCluster) {
      const currentElementPos = formatContext.ioReader.getPos()
      readTopLevelPos.add(currentElementPos)
      const id = await readEbmlId(formatContext, this.context.header.maxIdLength)

      if (id === errorType.DATA_INVALID) {
        await this.syncTopLevelElement(formatContext, 2)
        continue
      }

      const length = await readVInt64(formatContext.ioReader, this.context.header.maxSizeLength)

      if (length === static_cast<int64>(errorType.DATA_INVALID as int32)) {
        await this.syncTopLevelElement(formatContext, 2)
        continue
      }

      if (id === EBMLId.SEEK_HEAD) {
        this.context.isLive = false
        this.context.seekHead = await parseEbmlSyntax(formatContext, length, EbmlSyntaxHeadSeek)
      }
      else if (id === EBMLId.CUES) {
        this.context.isLive = false
        this.context.cues = await parseEbmlSyntax(formatContext, length, EbmlSyntaxCues)
        this.context.isCuesLoaded = true
      }
      else if (id === EBMLId.CHAPTERS) {
        this.context.isLive = false
        this.context.chapters = await parseEbmlSyntax(formatContext, length, EbmlSyntaxChapters)
      }
      else if (id === EBMLId.INFO) {
        this.context.info = await parseEbmlSyntax(formatContext, length, EbmlSyntaxInfo)
      }
      else if (id === EBMLId.TAGS) {
        this.context.tags = await parseEbmlSyntax(formatContext, length, EbmlSyntaxTags)
      }
      else if (id === EBMLId.ATTACHMENTS) {
        this.context.attachments = await parseEbmlSyntax(formatContext, length, EbmlSyntaxAttachments)
        if (this.context.deferFontAttachments) {
          await restoreNonFontAttachments(formatContext.ioReader, this.context.attachments.entry ?? [])
        }
      }
      else if (id === EBMLId.TRACKS) {
        hasTracks = true
        this.context.tracks = await parseEbmlSyntax(formatContext, length, EbmlSyntaxTracks)
      }
      else if (id === EBMLId.CLUSTER) {
        hasCluster = true
        this.context.firstCluster = currentElementPos
        if (this.context.isLive || !this.context.seekHead || !(formatContext.ioReader.flags & IOFlags.SEEKABLE)) {
          break
        }
        const entry = this.context.seekHead.entry
        let i = 0
        for (; i < entry.length; i++) {
          const pos = entry[i].pos + this.context.segmentStart
          if (!readTopLevelEbml.has(entry[i].id) && !readTopLevelPos.has(pos)) {
            // Preview clients need the cue index before the first seek.
            if (!this.options.collectCuePreviews && (formatContext.ioReader.flags & IOFlags.NETWORK) && entry[i].id === EBMLId.CUES) {
              readTopLevelEbml.add(entry[i].id)
              readTopLevelPos.add(pos)
              this.context.isCuesLoaded = false
              continue
            }
            await formatContext.ioReader.seek(pos)
            break
          }
        }
        if (i === entry.length) {
          break
        }
      }
      else {
        await formatContext.ioReader.skip(static_cast<int32>(length))
      }
      readTopLevelEbml.add(id)
    }

    if (this.context.firstCluster > 0) {
      await formatContext.ioReader.seek(this.context.firstCluster)
    }

    for (const track of this.context.tracks?.entry ?? []) {
      if (!track.encodings) {
        continue
      }
      const subtitle = track.type === MATROSKATrackType.SUBTITLE
      const entries = contentEncodings(track.encodings.entry ?? [])
      const data = track.codecPrivate?.data
      const decoded = entries && data
        ? await decodeContentData(data, entries, 2, subtitle ? subtitleBlockLimit : mediaBlockLimit)
        : data
      if (!entries || (data && !decoded)) {
        if (!subtitle) {
          logger.error(`invalid or unsupported content encoding on Matroska track ${track.number}`)
          return entries ? errorType.DATA_INVALID : errorType.FORMAT_NOT_SUPPORT
        }
        // Leave the track number in the demux map, but do not offer a
        // decoder for an unsupported or malformed subtitle encoding.
        track.codecId = ''
        track.codecPrivate = undefined
        track.encodings = undefined
        continue
      }
      if (decoded) {
        track.codecPrivate.data = decoded
        track.codecPrivate.size = BigInt(decoded.length)
      }
      track.encodings.entry = entries.filter((entry) => (entry.scope ?? 1) & 1)
      track.needDecompression = !!track.encodings.entry.length
    }

    this.analyzeStreams(formatContext)

    return 0
  }

  private parseAdditions(avpacket: pointer<AVPacket>, additions: Additions, stream: AVStream) {
    for (let i = 0; i < additions.entry.length; i++) {
      const addition = additions.entry[i]
      if (addition.additional?.size) {
        if (addition.additionalId === MATROSKABlockAddIdType.ITU_T_T35) {
          // TODO handle ITU_T_T35
          logger.warn('ITU_T_T35 not support now')
        }
        if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_WEBVTT) {
          const content = text.decode(addition.additional.data)
          const list = content.split('\n')
          if (list.length >= 2) {
            if (list[0]) {
              const buffer = text.encode(list[0])
              const data = avMalloc(buffer.length)
              memcpyFromUint8Array(data, buffer.length, buffer)
              addAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_WEBVTT_SETTINGS, data, buffer.length)
            }
            if (list[1]) {
              const buffer = text.encode(list[1])
              const data = avMalloc(buffer.length)
              memcpyFromUint8Array(data, buffer.length, buffer)
              addAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_WEBVTT_IDENTIFIER, data, buffer.length)
            }
          }
        }
        else {
          const data = avMalloc(addition.additional.data.length + 8)
          intwrite.wb64(data, static_cast<uint64>(addition.additionalId ?? MATROSKABlockAddIdType.OPAQUE))
          memcpyFromUint8Array(data + 8, addition.additional.data.length, addition.additional.data)
          addAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_MATROSKA_BLOCKADDITIONAL, data, addition.additional.data.length + 8)
          if (addition.additionalId === 1
            && (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_VP8
              || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_VP9
              || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_AV1
            )
          ) {
            stream.codecpar.flags |= AVCodecParameterFlags.AV_CODECPAR_FLAG_ALPHA
          }
        }
      }
    }
  }

  private processAss(avpacket: pointer<AVPacket>, stream: AVStream) {

    const track = stream.privData as TrackEntry

    const context = text.decode(getAVPacketData(avpacket))

    const start = avRescaleQ(avpacket.pts, avpacket.timeBase, AV_MILLI_TIME_BASE_Q)
    const end = avRescaleQ(avpacket.pts + avpacket.duration, avpacket.timeBase, AV_MILLI_TIME_BASE_Q)
    const buffer = text.encode(matroskaAssDialogue(context, start, end, !!track.ass.ssa))

    const data: pointer<uint8> = avMalloc(buffer.length)
    memcpyFromUint8Array(data, buffer.length, buffer)
    addAVPacketData(avpacket, data, buffer.length)
  }

  private async parseBlock(formatContext: AVIFormatContext, packet: pointer<AVPacket>, cluster: Cluster, cue?: IndexedSubtitle) {
    const source = cluster.blockGroup?.block ?? cluster.block
    if (!source?.data || source.data.length < 4) {
      return errorType.DATA_INVALID
    }
    const buffer = source.data
    const basePos = source.pos

    let isKey = -1
    let additions: Additions
    let duration = 0n

    if (cluster.blockGroup?.block) {
      additions = cluster.blockGroup.additions
      if (cluster.blockGroup.reference) {
        isKey = cluster.blockGroup.reference.length === 0 ? 1 : 0
      }
      else {
        isKey = 1
      }
      if (cluster.blockGroup.duration) {
        duration = cluster.blockGroup.duration
      }
    }

    if (!this.blockReader) {
      this.blockReader = new BufferReader(buffer)
    }
    else {
      this.blockReader.resetBuffer(buffer)
    }

    const now = this.blockReader.getPos()

    const trackNumber = static_cast<uint32>(await readVInt64(this.blockReader, 8))
    if (cue && cue.track !== trackNumber) {
      return errorType.EAGAIN
    }

    const stream = findStreamByTrackNumber(formatContext.streams, trackNumber)

    if (!stream) {
      logger.error(`invalid track number ${trackNumber}`)
      return errorType.EAGAIN
    }

    if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_SUBTITLE && stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_NONE) {
      return errorType.EAGAIN
    }
    const timestamp = this.blockReader.readInt16()
    const flags = this.blockReader.readUint8()
    if (isKey === -1) {
      isKey = (flags & 0x80) ? 1 : 0
    }

    const lacing = (flags >>> 1) & 0x03

    let frameCount = 0
    let frameSize: number[] = []

    switch (lacing) {
      case MATROSKALacingMode.XIPH: {
        frameCount = this.blockReader.readUint8() + 1
        let sum = 0
        for (let i = 0; i < frameCount - 1; i++) {
          let size = 0
          while (true) {
            const next = this.blockReader.readUint8()
            if (next === 0) {
              break
            }
            if (next !== 0xff) {
              size += next
              break
            }
            size += 0xff
          }
          sum += size
          frameSize.push(size)
        }
        // the last frame
        frameSize.push(buffer.length - static_cast<int32>(this.blockReader.getPos() - now) - sum)
        break
      }
      case MATROSKALacingMode.EBML: {
        frameCount = this.blockReader.readUint8() + 1
        frameSize.push(await readVInt(this.blockReader, 4))
        let sum = frameSize[0]
        for (let i = 1; i < frameCount - 1; i++) {
          const next = await readVSint(this.blockReader, 4)
          let size = next + frameSize[i - 1]
          sum += size
          frameSize.push(size)
        }
        // the last frame
        frameSize.push(buffer.length - static_cast<int32>(this.blockReader.getPos() - now) - sum)

        break
      }

      case MATROSKALacingMode.FIXED_SIZE:
        frameCount = this.blockReader.readUint8() + 1
        const size = (buffer.length - static_cast<int32>(this.blockReader.getPos() - now)) / frameCount

        assert(size === (size >>> 0))

        for (let i = 0; i < frameCount; i++) {
          frameSize.push(size)
        }
        break
      case MATROSKALacingMode.NO_LACING:
        frameCount = 1
        frameSize.push(buffer.length - static_cast<int32>(this.blockReader.getPos() - now))
        break
    }

    const track = stream.privData as TrackEntry
    const trackTimestampScale = track.timeScale || 1

    // 纳秒时间戳
    const blockTime = cue ? cue.time : cluster.timeCode + static_cast<int64>((timestamp * trackTimestampScale) as double)
    let pts = blockTime * static_cast<int64>(this.context.info.timestampScale)
    // Convert CodecDelay once in the track clock. Truncating the signed
    // difference toward zero would shorten only the frame spanning zero.
    pts /= 1000n
    pts = avRescaleQ(pts, AV_TIME_BASE_Q, stream.timeBase)
    if (track.codecDelay) {
      const ticks = BigInt(stream.timeBase.num) * 1000000000n
      pts -= (track.codecDelay * BigInt(stream.timeBase.den) + ticks / 2n) / ticks
    }

    const durationTicks = duration ? static_cast<int64>((static_cast<double>(duration) * trackTimestampScale) as double) : cue?.duration ?? 0n
    duration = durationTicks * static_cast<int64>(this.context.info.timestampScale)
      || (track.defaultDuration || 0n) * static_cast<int64>(frameCount)
    duration /= 1000n
    duration = avRescaleQ(duration, AV_TIME_BASE_Q, stream.timeBase)

    const frames: { pos: bigint, data: Uint8Array }[] = []
    if (track.needDecompression) {
      // Validate and expand the whole lace before publishing any packets.
      // All frames share one budget, including stripped header bytes.
      const subtitle = track.type === MATROSKATrackType.SUBTITLE
      let remaining = subtitle ? subtitleBlockLimit : mediaBlockLimit
      let available = buffer.length - Number(this.blockReader.getPos() - now)
      for (const size of frameSize) {
        const pos = this.blockReader.getPos()
        const frame = size >= 0 && size <= remaining && size <= available
          ? await decodeContentData(this.blockReader.readBuffer(size), track.encodings.entry, 1, remaining)
          : null
        if (!frame?.length) {
          return subtitle ? errorType.EAGAIN : errorType.DATA_INVALID
        }
        remaining -= frame.length
        available -= size
        frames.push({ pos, data: frame })
      }
    }

    let opusLengths: number[]
    let discard: ReturnType<typeof opusDiscard>
    if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_OPUS) {
      let offset = Number(this.blockReader.getPos() - now)
      opusLengths = frameSize.map((size, index) => {
        const payload = frames[index]?.data ?? buffer.subarray(offset, offset + size)
        offset += size
        return opus.getBufferSamples(payload)
      })
      if (opusLengths.some((length) => !length || length > 5760)) {
        return errorType.DATA_INVALID
      }
      pts = opusBlockStart(
        blockTime, BigInt(this.context.info.timestampScale), track.codecDelay ?? 0n,
        this.nextOpusSample.get(stream.index)
      )
      discard = opusDiscard(opusLengths, cluster.blockGroup?.discardPadding ?? 0n)
    }

    const blockPts = pts
    for (let i = 0; i < frameCount; i++) {
      const avpacket = i !== 0 ? createAVPacket() : packet

      const size = frames[i]?.data.length ?? frameSize[i]

      avpacket.pos = basePos + (frames[i]?.pos ?? this.blockReader.getPos())
      avpacket.streamIndex = stream.index
      avpacket.timeBase = stream.timeBase
      avpacket.pts = pts
      avpacket.size = size
      avpacket.duration = duration
        ? blockPts + static_cast<int64>(Math.round(static_cast<double>(duration) / frameCount * (i + 1)) as double) - pts
        : NOPTS_VALUE_BIGINT
      if (opusLengths) {
        avpacket.duration = BigInt(opusLengths[i])
        const { start, end } = discard[i]
        if (start || end) {
          const skip = avMalloc(10)
          intwrite.wl32(skip, start)
          intwrite.wl32(skip + 4, end)
          intwrite.wl16(skip + 8, 0)
          addAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_SKIP_SAMPLES, skip, 10)
        }
      }
      const data: pointer<uint8> = avMalloc(size)
      const payload = frames[i]?.data ?? this.blockReader.readBuffer(frameSize[i])
      memcpyFromUint8Array(data, payload.length, payload)

      addAVPacketData(avpacket, data, size)

      if (isKey && i === 0 && track.type === MATROSKATrackType.VIDEO
        && !this.context.cues?.entry?.length && (formatContext.ioReader.flags & IOFlags.SEEKABLE)) {
        let keys = this.videoKeyClusters.get(stream.index)
        if (!keys) {
          this.videoKeyClusters.set(stream.index, keys = new Map())
        }
        keys.set(blockTime * static_cast<int64>(this.context.info.timestampScale) / 1000n, cluster.pos)
      }

      if (this.options.collectCuePreviews && isKey && i === 0 && track.type === MATROSKATrackType.VIDEO
        && this.context.cues?.entry?.length && size <= 512 * 1024) {
        const group = cluster.blockGroup?.block ? cluster.blockGroup : undefined
        const block = (group?.block ?? cluster.block)?.elementPos
        if (block != null && cluster.payloadPos != null && (!group || group.elementPos != null)) {
          this.previewPackets ??= new CuePackets()
          this.previewPackets.remember({
            stream: stream.index,
            seconds: Number(blockTime) * this.context.info.timestampScale / 1e9,
            cluster: cluster.pos,
            payload: cluster.payloadPos,
            block,
            group: group?.elementPos,
            data: getAVPacketData(avpacket)
          }, flags, !!group?.nonSimple)
        }
      }

      if (stream.codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_VIDEO) {
        if (stream.codecpar.codecId !== AVCodecID.AV_CODEC_ID_HDMV_PGS_SUBTITLE
          || (payload[0] === 0x16 && (payload[10] & 0xc0))) {
          avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_KEY
        }
        avpacket.dts = pts
      }
      else {
        if (isKey) {
          avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_KEY
        }
        if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_H264
          || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_HEVC
          || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_VVC
        ) {
          if (stream.codecpar.flags & AVCodecParameterFlags.AV_CODECPAR_FLAG_H26X_ANNEXB) {
            avpacket.flags |= AVPacketFlags.AV_PKT_FLAG_H26X_ANNEXB
          }
          else {
            avpacket.flags &= ~AVPacketFlags.AV_PKT_FLAG_H26X_ANNEXB
          }
        }
      }

      if (additions) {
        this.parseAdditions(avpacket, additions, stream)
      }
      if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_WEBVTT) {
        if (track.codecId.startsWith('D_WEBVTT/')) {
          const payload = webmCue(getAVPacketData(avpacket))
          if (payload) {
            writePayload(avpacket, payload)
          }
        }
        else if (track.codecId === 'S_TEXT/WEBVTT') {
          const content = text.decode(getAVPacketData(avpacket))
          const mapped = mapInlineTimes(content, avRescaleQ(pts, stream.timeBase, AV_MILLI_TIME_BASE_Q))
          if (content !== mapped) {
            writePayload(avpacket, { text: text.encode(mapped) })
          }
        }
      }
      if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_SSA
        || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_ASS
      ) {
        this.processAss(avpacket, stream)
      }

      if (i !== 0) {
        formatContext.interval.packetBuffer.push(avpacket)
      }

      if (this.context.maxPts < pts) {
        this.context.maxPts = pts
      }
      pts += avpacket.duration === NOPTS_VALUE_BIGINT ? 0n : avpacket.duration
    }
    if (opusLengths) {
      this.nextOpusSample.set(stream.index, pts)
    }

    return 0
  }

  private addClusterIndex(clusterIndex: ClusterIndex) {

    if (this.context.clusterIndexesPosMap.has(clusterIndex.pos)) {
      return
    }

    const index = array.binarySearch(this.context.clusterIndexes, (sample) => {
      if (sample.time < clusterIndex.time) {
        return 1
      }
      else {
        return -1
      }
    })
    if (index > -1) {
      this.context.clusterIndexesPosMap.set(clusterIndex.pos, index)
      this.context.clusterIndexes.splice(index, 0, clusterIndex)
    }
    else {
      this.context.clusterIndexesPosMap.set(clusterIndex.pos, this.context.clusterIndexes.length)
      this.context.clusterIndexes.push(clusterIndex)
    }
  }

  public hasIndexedSubtitle(formatContext: AVIFormatContext, index: number) {
    const track = formatContext.streams[index].privData as TrackEntry
    return this.seekSubtitles.some((cue) => cue.track === track.number)
  }

  public async readAVPacket(formatContext: AVIFormatContext, avpacket: pointer<AVPacket>): Promise<number> {
    while (this.seekSubtitles.length) {
      // Include the in-flight block in the remaining pre-roll until the
      // demuxer can deliver it, even when indexed IO crosses a worker.
      const cue = this.seekSubtitles[0]
      try {
        const cluster = this.preparedSubtitles.get(cue) || await this.readIndexedSubtitle(formatContext, cue)
        if (cluster && await this.parseSubtitleBlock(formatContext, avpacket, cluster, cue)) {
          return 0
        }
      }
      finally {
        this.preparedSubtitles.delete(cue)
        this.seekSubtitles.shift()
      }
    }

    const io = formatContext.ioReader
    const cluster = this.context.currentCluster
    while (true) {
      // Timestamp is mandatory but need not precede the first Block. Drain
      // any preceding blocks in file order before reading more from the IO.
      if (cluster.timeCode >= 0n && this.beforeTimestamp.length) {
        const pending = this.beforeTimestamp.pop()
        pending.timeCode = cluster.timeCode
        const ret = await this.parseBlock(formatContext, avpacket, pending)
        if (ret !== errorType.EAGAIN) {
          return ret
        }
        continue
      }

      const now = io.getPos()
      const id = await readEbmlId(formatContext, this.context.header.maxIdLength)
      const sizePos = io.getPos()
      const length = id === errorType.DATA_INVALID ? -1n : await readVInt64(io, this.context.header.maxSizeLength)
      if (length < 0n) {
        this.beforeTimestamp.length = 0
        this.clusterEnd = -1n
        await this.syncTopLevelElement(formatContext)
        continue
      }
      const payload = io.getPos()
      const unknown = (1n << (7n * (payload - sizePos))) - 1n
      if (id === EBMLId.CLUSTER) {
        if (this.beforeTimestamp.length) {
          return errorType.DATA_INVALID
        }
        // Keep the absolute offset from the reader. Position (A7) is
        // segment-relative and must never replace a file or cue offset.
        cluster.pos = now
        cluster.payloadPos = payload
        cluster.timeCode = -1n
        this.clusterEnd = length === unknown ? -1n : payload + length
        continue
      }
      if (length === unknown) {
        return errorType.DATA_INVALID
      }
      if (id === EBMLId.CLUSTER_TIME_CODE || id === EBMLId.SIMPLE_BLOCK || id === EBMLId.BLOCK_GROUP) {
        if (cluster.pos < 0n || (this.clusterEnd >= 0n && payload + length > this.clusterEnd)) {
          return errorType.DATA_INVALID
        }
        if (id === EBMLId.CLUSTER_TIME_CODE) {
          if (length > 8n || cluster.timeCode >= 0n) {
            return errorType.DATA_INVALID
          }
          cluster.timeCode = BigInt(await readUint(formatContext, length))
          if (!this.context.isLive) {
            this.addClusterIndex({ time: cluster.timeCode, pos: cluster.pos })
          }
          this.beforeTimestamp.reverse()
          continue
        }
        if (length > BigInt(mediaBlockLimit) || (cluster.timeCode < 0n
          && (this.beforeTimestamp.length >= 4096 || payload + length - cluster.payloadPos > BigInt(mediaBlockLimit)))) {
          return errorType.DATA_INVALID
        }
        // A fresh object also isolates the next BlockGroup from any
        // discarded track or empty Cluster left by a track filter.
        const entry: Cluster = { timeCode: cluster.timeCode, pos: cluster.pos, payloadPos: cluster.payloadPos }
        if (id === EBMLId.SIMPLE_BLOCK) {
          entry.block = { elementPos: now, pos: payload, size: length, data: await io.readBuffer(static_cast<int32>(length)) }
        }
        else {
          entry.blockGroup = await parseEbmlSyntax(formatContext, length, EbmlSyntaxBlockGroup)
          entry.blockGroup.elementPos = now
        }
        if (cluster.timeCode < 0n) {
          this.beforeTimestamp.push(entry)
          continue
        }
        const ret = await this.parseBlock(formatContext, avpacket, entry)
        if (ret !== errorType.EAGAIN) {
          return ret
        }
        continue
      }
      if (id === EBMLId.CLUSTER_POSITION || id === EBMLId.CLUSTER_PREV_SIZE || id === EBMLId.CLUSTER_SILENT_TRACKS
        || id === EBMLId.CUES || id === EBMLId.TAGS || id === EBMLId.ATTACHMENTS || id === EBMLId.CHAPTERS
        || id === EBMLId.INFO || id === EBMLId.TRACKS || id === EBMLId.SEEK_HEAD || id === EBMLId.VOID || id === EBMLId.CRC32) {
        // The reader takes a signed 32-bit count, while an EBML extent
        // may include multiple gigabytes of padding or attachments.
        let remaining = length
        while (remaining > 0n) {
          const chunk = remaining > 0x40000000n ? 0x40000000n : remaining
          await io.skip(static_cast<int32>(chunk))
          remaining -= chunk
        }
        continue
      }
      this.beforeTimestamp.length = 0
      this.clusterEnd = -1n
      await this.syncTopLevelElement(formatContext)
    }
  }

  private async parseSubtitleBlock(formatContext: AVIFormatContext, packet: pointer<AVPacket>, cluster: Cluster, cue: IndexedSubtitle) {
    const previous = formatContext.interval.packetBuffer.length
    try {
      return await this.parseBlock(formatContext, packet, cluster, cue) === 0
    }
    catch (error) {
      unrefAVPacket(packet)
      formatContext.interval.packetBuffer.splice(previous).forEach((item) => destroyAVPacket(item))
      if (formatContext.ioReader.flags & IOFlags.ABORT) {
        throw error
      }
      logger.warn('Ignoring malformed indexed subtitle block')
      return false
    }
  }

  private async readIndexedSubtitle(formatContext: AVIFormatContext, cue: IndexedSubtitle): Promise<Cluster> {
    const io = formatContext.ioReader, resume = io.getPos()
    try {
      await io.seek(this.context.segmentStart + cue.cluster)
      if (await readEbmlId(formatContext, this.context.header.maxIdLength) !== EBMLId.CLUSTER) {
        return null
      }
      const size = await readVInt64(io, 8)
      const start = io.getPos()
      if (cue.relative < 0n || cue.relative >= size) {
        return null
      }
      await io.seek(start + cue.relative)
      const id = await readEbmlId(formatContext, this.context.header.maxIdLength)
      const length = await readVInt64(io, 8)
      if (length <= 0n || length > 4n * 1024n * 1024n || io.getPos() + length > start + size) {
        return null
      }
      const cluster: Cluster = { timeCode: 0n, pos: start, block: { pos: -1n, size: -1n }, blockGroup: { block: null } }
      if (id === EBMLId.BLOCK_GROUP) {
        await parseEbmlSyntax(formatContext, length, EbmlSyntaxBlockGroup, cluster.blockGroup)
        if (!cluster.blockGroup.block?.data) {
          return null
        }
      }
      else if (id === EBMLId.SIMPLE_BLOCK) {
        cluster.block = { pos: io.getPos(), size: length, data: await io.readBuffer(static_cast<int32>(length)) }
      }
      else {
        return null
      }
      return cluster
    }
    catch (error) {
      if (io.flags & IOFlags.ABORT) {
        throw error
      }
      logger.warn('ignoring an unreadable subtitle cue position')
      return null
    }
    finally {
      // Read-ahead may already have reached EOF. Restoring that cursor is
      // valid, but eagerly filling it would discard the cue we just read.
      await io.seek(resume, false, false)
    }
  }

  // A timestamp index cannot tell whether a presentation reuses an older
  // palette/object. Probe backwards to the acquisition point and replay the
  // actual indexed blocks in decode order, without re-reading their ranges.
  private async restoreSubtitleHistory(formatContext: AVIFormatContext, plan: ReturnType<typeof subtitlesAtSeek>) {
    const restored: IndexedSubtitle[] = []
    let remaining = 16 * 1024 * 1024
    for (const [number, history] of plan.history) {
      const track = this.context.tracks.entry.find((item) => item.number === number)
      const packets: IndexedSubtitle[] = []
      for (let i = history.length - 1; i >= 0 && remaining > 0; i--) {
        const cue = history[i]
        if (cue.cluster >= plan.cluster) {
          continue
        }
        const cluster = await this.readIndexedSubtitle(formatContext, cue)
        if (!cluster) {
          continue
        }
        const data = cluster.block?.data || cluster.blockGroup.block?.data
        if (!data?.length || data.length > remaining) {
          break
        }
        remaining -= data.length
        this.preparedSubtitles.set(cue, cluster)
        packets.push(cue)
        const width = Math.clz32(data[0]) - 23
        if (width < 1 || width > 8) {
          break
        }
        // A laced block has additional frame headers.
        if (data[width + 2] & 6) {
          continue
        }
        const payload = data.subarray(width + 3)
        const frame = track.needDecompression ? await decodeContentData(payload, track.encodings.entry, 1) : payload
        if (!frame) {
          continue
        }
        if (track.codecId === 'S_HDMV/PGS') {
          if (frame[0] === 0x16 && frame[10] & 0xc0) {
            break
          }
        }
        else {
          const pos = frame[0] === 0x20 ? 2 : 0
          if (frame[pos] === 0x0f && frame[pos + 1] === 0x10 && frame[pos + 7] & 0x0c) {
            break
          }
        }
      }
      restored.push(...packets.reverse())
    }
    const missing = plan.blocks.filter((block) => !restored.some((previous) => previous.cluster === block.cluster
      && previous.relative === block.relative && previous.track === block.track))
    return restored.concat(missing)
  }

  /** A delay change can move the requested cue to before the most recent
   * media seek. Revisit only that track's indexed blocks and restore the
   * reader position, packet queue and media timestamps before returning. */
  public async readSubtitleWindow(formatContext: AVIFormatContext, index: number, fromMs: bigint, toMs: bigint) {
    const packets: AVPacketSerialize[] = []
    const stream = formatContext.streams[index]
    const cues = this.context.cues?.entry
    if (this.subtitleResume < 0n || !cues?.length || stream.codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
      return packets
    }
    const track = stream.privData as TrackEntry
    const id = track.number
    const stateful = track.codecId === 'S_HDMV/PGS' || track.codecId === 'S_DVBSUB'
    const scale = BigInt(this.context.info.timestampScale)
    const target = toMs * 1000000n / scale
    const offset = (toMs - fromMs) * 1000000n / scale
    const plan = subtitlesAtSeek(
      cues, new Set([id]), target, this.subtitleResume,
      new Set(stateful || track.codecId === 'S_VOBSUB' ? [id] : []),
      new Map([[id, offset]]), new Set(stateful ? [id] : []), this.seekSubtitles
    )
    const blocks = await this.restoreSubtitleHistory(formatContext, plan)
    const maxPts = this.context.maxPts
    let bytes = 0
    try {
      for (const cue of blocks) {
        if (bytes >= 16 * 1024 * 1024 || packets.length >= 8192) {
          break
        }
        const cluster = this.preparedSubtitles.get(cue) || await this.readIndexedSubtitle(formatContext, cue)
        if (!cluster) {
          continue
        }
        const packet = createAVPacket()
        const previous = formatContext.interval.packetBuffer.length
        try {
          if (await this.parseSubtitleBlock(formatContext, packet, cluster, cue)) {
            packets.push(serializeAVPacket(packet))
            bytes += packet.size
            for (let i = previous; i < formatContext.interval.packetBuffer.length; i++) {
              const next = formatContext.interval.packetBuffer[i]
              packets.push(serializeAVPacket(next))
              bytes += next.size
            }
          }
        }
        finally {
          destroyAVPacket(packet)
          formatContext.interval.packetBuffer.splice(previous).forEach((item) => destroyAVPacket(item))
        }
      }
    }
    finally {
      this.context.maxPts = maxPts
      blocks.forEach((cue) => this.preparedSubtitles.delete(cue))
    }
    return packets
  }

  private async syncTopLevelElement(formatContext: AVIFormatContext, analyzeCount: int32 = 3) {
    let pos: int64 = NOPTS_VALUE_BIGINT

    while (true) {
      try {

        if (formatContext.ioReader.flags & IOFlags.ABORT) {
          break
        }

        const now = formatContext.ioReader.getPos()

        const id = await formatContext.ioReader.peekUint32()

        if (id === EBMLId.CLUSTER
          || id === EBMLId.CUES
          || id === EBMLId.TAGS
          || id === EBMLId.ATTACHMENTS
          || id === EBMLId.CHAPTERS
          || id === EBMLId.INFO
          || id === EBMLId.TRACKS
          || id === EBMLId.SEEK_HEAD
        ) {
          pos = now
          let count = 0

          await formatContext.ioReader.skip(4)

          const length = await readVInt64(formatContext.ioReader, this.context.header.maxSizeLength)

          if (length === static_cast<int64>(errorType.DATA_INVALID)) {
            await formatContext.ioReader.seek(now + 1n)
            continue
          }

          await formatContext.ioReader.skip(static_cast<int32>(length))
          while (count <= analyzeCount) {
            const id = await readEbmlId(formatContext, this.context.header.maxIdLength)
            const length = await readVInt64(formatContext.ioReader, this.context.header.maxSizeLength)
            if (id === EBMLId.CLUSTER
              || id === EBMLId.CUES
              || id === EBMLId.TAGS
              || id === EBMLId.ATTACHMENTS
              || id === EBMLId.CHAPTERS
              || id === EBMLId.INFO
              || id === EBMLId.TRACKS
              || id === EBMLId.SEEK_HEAD
            ) {
              count++
              await formatContext.ioReader.skip(static_cast<int32>(length))
            }
            else {
              break
            }
          }
          if (count < analyzeCount) {
            await formatContext.ioReader.seek(pos + 1n)
            pos = NOPTS_VALUE_BIGINT
          }
          else {
            break
          }
        }
        else {
          await formatContext.ioReader.skip(1)
          pos = NOPTS_VALUE_BIGINT
        }
      }
      catch (error) {
        break
      }
    }

    if (pos !== NOPTS_VALUE_BIGINT) {
      await formatContext.ioReader.seek(pos)
    }
  }

  public async seek(formatContext: AVIFormatContext, stream: AVStream, timestamp: int64, flags: int32): Promise<int64> {
    this.nextOpusSample.clear()

    const now = formatContext.ioReader.getPos()
    this.subtitleResume = -1n
    this.seekSubtitles.length = 0
    this.preparedSubtitles.clear()

    if (flags & AVSeekFlags.BYTE) {
      await formatContext.ioReader.seek(timestamp)
      this.beforeTimestamp.length = 0
      this.clusterEnd = -1n
      return now
    }

    const pts = avRescaleQ(timestamp, stream.timeBase, AV_TIME_BASE_Q)

    let pos: int64 = NOPTS_VALUE_BIGINT

    if (!this.context.isCuesLoaded) {
      const cues = this.context.seekHead?.entry?.find((item) => item.id === EBMLId.CUES)
      if (cues) {
        await formatContext.ioReader.seek(cues.pos + this.context.segmentStart)
        // id
        await readEbmlId(formatContext, this.context.header.maxIdLength)
        const length = await readVInt64(formatContext.ioReader, this.context.header.maxSizeLength)
        this.context.cues = await parseEbmlSyntax(formatContext, length, EbmlSyntaxCues)
        this.context.isCuesLoaded = true
      }
    }

    if (this.context.cues?.entry.length) {
      const track = stream.privData as TrackEntry
      const timestampScale = static_cast<int64>(this.context.info.timestampScale)
      // Many Matroska files index only video. An audio-only player reading
      // the same file must not decode from the last cluster it happened to
      // visit (possibly minutes away) when seeking an unindexed audio track.
      const videoTrack = track.type === MATROSKATrackType.AUDIO
        ? this.context.tracks?.entry.find((t) => t.type === MATROSKATrackType.VIDEO)
        : undefined
      let videoCluster: int64 = NOPTS_VALUE_BIGINT
      for (const cue of this.context.cues.entry) {
        const time = (cue.time || 0n) * timestampScale / 1000n
        if (time > pts && (pos !== NOPTS_VALUE_BIGINT || videoCluster !== NOPTS_VALUE_BIGINT)) {
          break
        }
        if (videoTrack && time <= pts) {
          const cluster = cue.pos?.find((p) => p.track === videoTrack.number)?.pos
          if (cluster !== undefined) {
            videoCluster = cluster + this.context.segmentStart
          }
        }
        const matchPos = cue.pos?.find((p) => p.track === track.number)
        if (matchPos?.pos === undefined) {
          continue
        }
        pos = matchPos.pos + this.context.segmentStart
        if (time > pts) {
          break
        }
      }
      if (pos === NOPTS_VALUE_BIGINT) {
        pos = videoCluster
      }
    }

    // A plain cluster boundary can start with a dependent frame. A subtitle
    // refresh at that position would discard pictures until the next GOP.
    const keys = this.videoKeyClusters.get(stream.index)
    if (pos === NOPTS_VALUE_BIGINT && keys) {
      let best = NOPTS_VALUE_BIGINT
      for (const [time, offset] of keys) {
        if (time > pts || time <= best) {
          continue
        }
        best = time
        pos = offset
      }
    }
    if (pos === NOPTS_VALUE_BIGINT && this.context.clusterIndexes.length) {
      for (let i = 0; i < this.context.clusterIndexes.length; i++) {
        const time = this.context.clusterIndexes[i].time * static_cast<int64>(this.context.info.timestampScale) / 1000n
        if (time > pts) {
          pos = this.context.clusterIndexes[Math.max(i - 1, 0)].pos
          break
        }
      }
      if (pos === NOPTS_VALUE_BIGINT) {
        pos = this.context.clusterIndexes[this.context.clusterIndexes.length - 1].pos
      }
    }

    if (pos !== NOPTS_VALUE_BIGINT) {
      const tracks = this.context.tracks?.entry.filter((t) => t.type === MATROSKATrackType.SUBTITLE)
      if (tracks?.length && this.context.cues?.entry.length) {
        const target = pts * 1000n / static_cast<int64>(this.context.info.timestampScale)
        const bitmaps = tracks.filter((t) => t.codecId === 'S_HDMV/PGS' || t.codecId === 'S_VOBSUB' || t.codecId === 'S_DVBSUB')
        const delays = new Map<number, bigint>()
        for (const subtitle of formatContext.streams) {
          if (subtitle.codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
            continue
          }
          const track = subtitle.privData as TrackEntry
          if (this.subtitleDelays.has(subtitle.index)) {
            delays.set(track.number, this.subtitleDelays.get(subtitle.index))
          }
        }
        const dependent = bitmaps.filter((track) => track.codecId !== 'S_VOBSUB'
          && delays.has(track.number))
        const seek = subtitlesAtSeek(
          this.context.cues.entry, new Set(tracks.map((t) => t.number)), target,
          pos - this.context.segmentStart, new Set(bitmaps.map((t) => t.number)), delays, new Set(dependent.map((t) => t.number))
        )
        this.seekSubtitles = await this.restoreSubtitleHistory(formatContext, seek)
        this.subtitleResume = seek.cluster
        pos = seek.cluster + this.context.segmentStart
      }
      await formatContext.ioReader.seek(pos)
      this.beforeTimestamp.length = 0
      this.clusterEnd = -1n
      return now
    }
    else if (formatContext.ioReader.getPos() !== now) {
      await formatContext.ioReader.seek(now, false, false)
    }

    return static_cast<int64>(errorType.FORMAT_NOT_SUPPORT)
  }

  public getAnalyzeStreamsCount(): number {
    // mkv 在 readheader 时分析了 track element，不需要在进行流分析
    return 0
  }
}
