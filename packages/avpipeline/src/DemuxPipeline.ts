/*
 * libmedia DemuxPipeline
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
  compileResource,
  errorType,
  type AVPacketPool,
  type AVPacket,
  type AVPacketRef,
  AVSeekFlags,
  AVCodecParameterFlags,
  NOPTS_VALUE_BIGINT,
  AVPacketPoolImpl,
  AVFormat,
  IOFlags,
  avFree,
  avMalloc,
  AVPacketFlags,
  AVCodecID,
  AVMediaType,
  AVPacketSideDataType,
  avRescaleQ2,
  NOPTS_VALUE,
  type AVStreamGroup,
  type AVStreamGroupInterface,
  AVDisposition,
  type AVStreamInterface,
  addAVPacketSideData,
  getAVPacketData,
  getAVPacketSideData,
  refAVPacket,
  serializeAVPacket,
  type AVPacketSerialize,
  analyzeAVFormat
} from '@libmedia/avutil'

import {
  AV_MILLI_TIME_BASE_Q,
  h264,
  hevc,
  vvc
} from '@libmedia/avutil/internal'

import {
  isPointer,
  type WebAssemblyResource,
  type Mutex,
  type List,
  Memory,
  SafeUint8Array,
  mapUint8Array,
  memcpy,
  memcpyFromUint8Array,
  config as cheapConfig
} from '@libmedia/cheap'

import {
  is,
  array,
  logger,
  bigint,
  isWorker,
  support
} from '@libmedia/common'

import {
  IOError,
  IOReader,
  IOWriter
} from '@libmedia/common/io'

import {
  LoopTask
} from '@libmedia/common/timer'

import {
  type RpcMessage,
  IPCPort,
  REQUEST
} from '@libmedia/common/network'

import {
  demux,
  type AVFormatContextInterface,
  type AVIFormatContext,
  createAVIFormatContext,
  type IFormat
} from '@libmedia/avformat'

import type { IRtspFormatOptions } from '@libmedia/avformat/IRtspFormat'
import type { IFlvFormatOptions } from '@libmedia/avformat/IFlvFormat'
import type IIsobmffFormat from '@libmedia/avformat/IIsobmffFormat'
import type { IIsobmffFormatOptions } from '@libmedia/avformat/IIsobmffFormat'
import type { IH264FormatOptions } from '@libmedia/avformat/IH264Format'
import type { IHevcFormatOptions } from '@libmedia/avformat/IHevcFormat'
import type { IVvcFormatOptions } from '@libmedia/avformat/IVvcFormat'
import type IAviFormat from '@libmedia/avformat/IAviFormat'
import type { IAviFormatOptions } from '@libmedia/avformat/IAviFormat'
import type IMatroskaFormat from '@libmedia/avformat/IMatroskaFormat'
import type { IMatroskaFormatOptions } from '@libmedia/avformat/IMatroskaFormat'

import type { TaskOptions } from './Pipeline'
import Pipeline from './Pipeline'
import PrefetchBudget from './PrefetchBudget'
import { CaptionOrder, CaptionReplay, extractClosedCaptions, type CaptionEncoding, type ClosedCaptionSample } from './ClosedCaptionPackets'
import SubtitlePacketHistory from './SubtitlePacketHistory'
import SubtitleSegmentIndex, { type SubtitleSegment } from './SubtitleSegmentIndex'
import takeAudioBatch from './takeAudioBatch'
import { Allocator } from '@libmedia/cheap/internal'

import type { Data } from '@libmedia/common'

export const STREAM_INDEX_ALL = -1
const MAX_QUEUE_LENGTH_DEFAULT = 5000

export interface DemuxTaskOptions extends TaskOptions {
  format?: AVFormat
  bufferLength?: number
  isLive?: boolean
  ioloaderOptions?: Data
  formatOptions?: Data
  mainTaskId?: string
  avpacketList: pointer<List<pointer<AVPacketRef>>>
  avpacketListMutex: pointer<Mutex>
  flags?: int32
}

type SelfTask = DemuxTaskOptions & {
  leftIPCPort: IPCPort
  rightIPCPorts: Map<number, IPCPort & { streamIndex?: number }>
  controlIPCPort: IPCPort

  formatContext: AVIFormatContext
  ioReader: IOReader
  iBuffer: pointer<uint8>
  oBuffer: pointer<uint8>

  cacheAVPackets: Map<number, pointer<AVPacketRef>[]>
  pendingAVPackets: Map<number, pointer<AVPacketRef>[]>
  cacheRequests: Map<number, RpcMessage>
  streamIndexFlush: Map<number, boolean>
  captions?: Map<number, CaptionOrder>
  captionReplay?: CaptionReplay
  captionCarrier?: boolean
  subtitleHistory?: SubtitlePacketHistory<AVPacketSerialize>
  lastSubtitleSeek?: bigint
  subtitleReplay: Map<number, AVPacketSerialize[]>
  subtitleQueueBytes: Map<number, number>

  realFormat: AVFormat

  demuxEnded: boolean
  prefetchSuspended?: boolean
  loop: LoopTask

  gopCounter: int32
  lastKeyFramePts: int64
  lastAudioDts: int64
  lastVideoDts: int64

  avpacketPool: AVPacketPool
}

export default class DemuxPipeline extends Pipeline {

  declare tasks: Map<string, SelfTask>

  constructor() {
    super()
  }

  private createTask(options: DemuxTaskOptions): number {
    let leftIPCPort: IPCPort
    let controlIPCPort: IPCPort

    if (options.mainTaskId) {
      const mainTask = this.tasks.get(options.mainTaskId)
      leftIPCPort = mainTask.leftIPCPort
      controlIPCPort = mainTask.controlIPCPort
    }
    else {
      assert(options.leftPort)
      leftIPCPort = new IPCPort(options.leftPort)
      if (options.controlPort) {
        controlIPCPort = new IPCPort(options.controlPort)
      }
    }

    assert(leftIPCPort)

    const bufferLength = options.bufferLength || 1 * 1024 * 1024

    const iBuf: pointer<uint8> = avMalloc(bufferLength)
    if (!iBuf) {
      return errorType.NO_MEMORY
    }
    const oBuf: pointer<uint8> = avMalloc(bufferLength)
    if (!oBuf) {
      return errorType.NO_MEMORY
    }

    const iBuffer = new SafeUint8Array(iBuf, bufferLength)
    const ioReader = new IOReader(bufferLength, true, iBuffer)

    const oBuffer = new SafeUint8Array(oBuf, bufferLength)
    const ioWriter = new IOWriter(bufferLength, true, oBuffer)

    if (!options.isLive) {
      ioReader.flags |= IOFlags.SEEKABLE
    }
    if (options.flags) {
      ioReader.flags |= options.flags
    }

    const segments = options.ioloaderOptions?.subtitleChannel ? new SubtitleSegmentIndex() : undefined
    ioReader.onFlush = async (buffer) => {

      assert(buffer.byteOffset >= iBuf && buffer.byteOffset < iBuf + bufferLength)

      const params: {
        pointer: pointer<void>
        length: size
        ioloaderOptions?: Data
      } = {
        pointer: reinterpret_cast<pointer<void>>(buffer.byteOffset as uint32),
        length: buffer.length
      }
      if (options.ioloaderOptions) {
        params.ioloaderOptions = options.ioloaderOptions
      }
      try {
        const result = await leftIPCPort.request<int32 | Uint8Array | { len: number, segment: SubtitleSegment }>('read', params)
        if (is.number(result)) {
          return result
        }
        if ('len' in result) {
          segments?.append(result.len, result.segment)
          return result.len
        }
        assert(result.length <= params.length)
        memcpyFromUint8Array(params.pointer, result.length, result)
        return result.length
      }
      catch (error) {
        return IOError.INVALID_OPERATION
      }
    }

    ioReader.onSeek = async (pos) => {
      try {
        const params: {
          pos: int64,
          ioloaderOptions?: Data
        } = {
          pos
        }
        if (options.ioloaderOptions) {
          params.ioloaderOptions = options.ioloaderOptions
        }
        const ret = await leftIPCPort.request<int32>('seek', params)
        if (ret === 0) {
          segments?.reset(pos)
        }
        return ret
      }
      catch (error) {
        return IOError.INVALID_OPERATION
      }
    }

    ioReader.onSize = async () => {
      try {
        return leftIPCPort.request<int64>('size')
      }
      catch (error) {
        return static_cast<int64>(IOError.INVALID_OPERATION)
      }
    }

    ioWriter.onFlush = async (buffer) => {
      assert(buffer.byteOffset >= oBuf && buffer.byteOffset < oBuf + bufferLength)

      const params: {
        pointer: pointer<uint8>
        length: int32
      } = {
        pointer: reinterpret_cast<pointer<uint8>>(buffer.byteOffset),
        length: buffer.length
      }
      try {
        return await leftIPCPort.request<int32>('write', params)
      }
      catch (error) {
        return IOError.INVALID_OPERATION
      }
    }

    const formatContext = createAVIFormatContext()
    formatContext.ioReader = ioReader
    formatContext.preserveSubtitleDocuments = !!options.formatOptions?.preserveSubtitleDocuments
    if (segments) {
      formatContext.subtitleSegmentAt = (pos) => segments.at(pos)
    }
    formatContext.ioWriter = ioWriter

    if (support.wasmBaseSupported) {
      formatContext.getDecoderResource = async (mediaType, codecId) => {
        if (!controlIPCPort) {
          return
        }
        const wasm: ArrayBuffer | WebAssemblyResource = await controlIPCPort.request('getDecoderResource', {
          codecId,
          mediaType
        })

        return compileResource(wasm, mediaType === AVMediaType.AVMEDIA_TYPE_VIDEO)
      }
    }

    this.tasks.set(options.taskId, {
      ...options,

      leftIPCPort,
      rightIPCPorts: new Map(),
      controlIPCPort,

      formatContext,
      ioReader,
      iBuffer: iBuf,
      oBuffer: oBuf,

      cacheAVPackets: new Map(),
      cacheRequests: new Map(),
      streamIndexFlush: new Map(),
      captions: options.formatOptions?.collectClosedCaptions ? new Map() : undefined,
      subtitleReplay: new Map(),
      subtitleQueueBytes: new Map(),
      pendingAVPackets: new Map(),

      realFormat: AVFormat.UNKNOWN,

      demuxEnded: false,
      loop: null,

      gopCounter: 0,
      lastKeyFramePts: 0n,
      lastAudioDts: 0n,
      lastVideoDts: 0n,

      avpacketPool: new AVPacketPoolImpl(accessof(options.avpacketList), options.avpacketListMutex)
    })

    return 0
  }

  public async openStream(taskId: string, maxProbeDuration: int32 = 3000) {
    const task = this.tasks.get(taskId)
    if (task) {
      // Opening a late rendition must not reopen an already-drained media
      // loader. Its channel has its own cursor on the shared master.
      let ret = task.ioloaderOptions?.subtitleChannel ? 0 : await task.leftIPCPort.request<int32>('open')

      if (ret < 0) {
        logger.error(`open ioloader failed, ret: ${ret}`)
        return ret
      }

      let format: AVFormat
      try {
        if (task.format !== AVFormat.RTSP) {
          format = await analyzeAVFormat(task.ioReader, task.format)
          const segment = task.formatContext.subtitleSegmentAt?.(task.ioReader.getPos())
          if (segment?.mimeType === 'application/ttml+xml') {
            format = AVFormat.TTML
          }
          if (segment?.mimeType === 'text/vtt') {
            format = AVFormat.WEBVTT
          }
          task.format = format
        }
        else {
          format = task.format
        }
      }
      catch (error) {
        return task.ioReader.error < 0 ? task.ioReader.error : errorType.DATA_INVALID
      }

      let iformat: IFormat

      switch (format) {
        case AVFormat.FLV:
          if (defined(ENABLE_DEMUXER_FLV)) {
            iformat = new ((await import('@libmedia/avformat/IFlvFormat')).default)(task.formatOptions as IFlvFormatOptions)
          }
          else {
            logger.error('flv format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.ISOBMFF:
          if (defined(ENABLE_DEMUXER_ISOBMFF) || defined(ENABLE_PROTOCOL_DASH)) {
            iformat = new ((await import('@libmedia/avformat/IIsobmffFormat')).default)(task.formatOptions as IIsobmffFormatOptions)
          }
          else {
            logger.error('mp4 format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.MPEGTS:
          if (defined(ENABLE_DEMUXER_MPEGPS) || defined(ENABLE_PROTOCOL_HLS)) {
            iformat = new ((await import('@libmedia/avformat/IMpegtsFormat')).default)
          }
          else {
            logger.error('mpegts format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.MPEGPS:
          if (defined(ENABLE_DEMUXER_MPEGPS)) {
            iformat = new ((await import('@libmedia/avformat/IMpegpsFormat')).default)
          }
          else {
            logger.error('mpegps format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.IVF:
          if (defined(ENABLE_DEMUXER_IVF)) {
            iformat = new ((await import('@libmedia/avformat/IIvfFormat')).default)
          }
          else {
            logger.error('ivf format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.OGG:
          if (defined(ENABLE_DEMUXER_OGG)) {
            iformat = new ((await import('@libmedia/avformat/IOggFormat')).default)
          }
          else {
            logger.error('oggs format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.MP3:
          if (defined(ENABLE_DEMUXER_MP3)) {
            iformat = new ((await import('@libmedia/avformat/IMp3Format')).default)
          }
          else {
            logger.error('mp3 format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.MATROSKA:
        case AVFormat.WEBM:
          if (defined(ENABLE_DEMUXER_MATROSKA)) {
            iformat = new ((await import('@libmedia/avformat/IMatroskaFormat')).default)(task.formatOptions as IMatroskaFormatOptions)
          }
          else {
            logger.error('matroska format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.AAC:
          if (defined(ENABLE_DEMUXER_AAC)) {
            iformat = new (((await import('@libmedia/avformat/IAacFormat')).default))
          }
          else {
            logger.error('aac format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.DTS:
          iformat = new (((await import('@libmedia/avformat/IDtsFormat')).default))
          break
        case AVFormat.FLAC:
          if (defined(ENABLE_DEMUXER_FLAC)) {
            iformat = new (((await import('@libmedia/avformat/IFlacFormat')).default))
          }
          else {
            logger.error('flac format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.WAV:
          if (defined(ENABLE_DEMUXER_WAV)) {
            iformat = new (((await import('@libmedia/avformat/IWavFormat')).default))
          }
          else {
            logger.error('wav format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.WEBVTT:
          if (defined(ENABLE_DEMUXER_WEBVTT)) {
            iformat = new (((await import('@libmedia/avformat/IWebVttFormat')).default))
          }
          else {
            logger.error('webvtt format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.SUBRIP:
          if (defined(ENABLE_DEMUXER_SUBRIP)) {
            iformat = new (((await import('@libmedia/avformat/ISubRipFormat')).default))
          }
          else {
            logger.error('subrip format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.ASS:
          if (defined(ENABLE_DEMUXER_ASS)) {
            iformat = new (((await import('@libmedia/avformat/IAssFormat')).default))
          }
          else {
            logger.error('ass format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.TTML:
          if (defined(ENABLE_DEMUXER_TTML)) {
            iformat = new (((await import('@libmedia/avformat/ITtmlFormat')).default))
          }
          else {
            logger.error('ttml format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.PGSSUP:
          if (defined(ENABLE_DEMUXER_PGSSUP)) {
            iformat = new (((await import('@libmedia/avformat/IPgsSupFormat')).default))
          }
          else {
            logger.error('pgs sup format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.H264:
          if (defined(ENABLE_DEMUXER_H264)) {
            iformat = new (((await import('@libmedia/avformat/IH264Format')).default))(task.formatOptions as IH264FormatOptions)
          }
          else {
            logger.error('h264 format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.HEVC:
          if (defined(ENABLE_DEMUXER_HEVC)) {
            iformat = new (((await import('@libmedia/avformat/IHevcFormat')).default))(task.formatOptions as IHevcFormatOptions)
          }
          else {
            logger.error('hevc format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.VVC:
          if (defined(ENABLE_DEMUXER_VVC)) {
            iformat = new (((await import('@libmedia/avformat/IVvcFormat')).default))(task.formatOptions as IVvcFormatOptions)
          }
          else {
            logger.error('vvc format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.RTSP:
          if (defined(ENABLE_PROTOCOL_RTSP)) {
            iformat = new (((await import('@libmedia/avformat/IRtspFormat')).default))(task.formatOptions as IRtspFormatOptions)
          }
          else {
            logger.error('vvc format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        case AVFormat.AVI:
          if (defined(ENABLE_DEMUXER_AVI)) {
            iformat = new (((await import('@libmedia/avformat/IAviFormat')).default))(task.formatOptions as IAviFormatOptions)
          }
          else {
            logger.error('avi format not support, maybe you can rebuild avmedia')
            return errorType.FORMAT_NOT_SUPPORT
          }
          break
        default:
          logger.error('format not support')
          return errorType.FORMAT_NOT_SUPPORT
      }

      assert(iformat)

      task.realFormat = format
      task.formatContext.iformat = iformat

      return demux.open(task.formatContext, {
        maxAnalyzeDuration: maxProbeDuration,
        fastOpen: task.isLive || !!task.ioloaderOptions?.subtitleChannel
      })
    }
    else {
      logger.fatal('task not found')
    }
  }

  public async getFormat(taskId: string) {
    const task = this.tasks.get(taskId)
    if (task) {
      return task.realFormat
    }
    else {
      logger.fatal('task not found')
    }
  }

  public async analyzeStreams(taskId: string): Promise<AVFormatContextInterface | int32> {
    const task = this.tasks.get(taskId)
    if (task) {

      let ret = await demux.analyzeStreams(task.formatContext)

      if (ret) {
        return ret
      }

      const probes = new Map<number, ClosedCaptionSample[]>()
      if (task.captions) {
        let bytes = 0
        for (const packet of task.formatContext.interval.packetBuffer) {
          const sample = this.captionSample(task, packet)
          if (!sample) {
            continue
          }
          task.captionCarrier = true
          bytes += sample.data.length
          if (bytes > 1024 * 1024) {
            break
          }
          const entries = probes.get(sample.source) || []
          entries.push(sample)
          probes.set(sample.source, entries)
        }
      }
      const streams: AVStreamInterface[] = []
      const streamGroups: AVStreamGroupInterface[] = []
      const matroska = task.realFormat === AVFormat.MATROSKA && task.formatOptions?.collectCuePreviews
        ? task.formatContext.iformat as IMatroskaFormat : undefined
      const fileSize = matroska ? Number(await task.ioReader.fileSize()) : 0
      for (let i = 0; i < task.formatContext.streams.length; i++) {
        const stream = task.formatContext.streams[i]
        streams.push({
          ...(matroska ? { matroskaPreview: matroska.videoCueIndex(stream, fileSize) } : {}),
          index: stream.index,
          id: stream.id,
          codecpar: addressof(stream.codecpar),
          nbFrames: stream.nbFrames,
          metadata: probes.has(stream.id)
            ? { ...stream.metadata, captionProbe: probes.get(stream.id).sort((a, b) => a.time - b.time) }
            : stream.metadata,
          duration: stream.duration,
          startTime: stream.startTime,
          disposition: stream.disposition,
          timeBase: {
            den: stream.timeBase.den,
            num: stream.timeBase.num
          },
          attachedPic: stream.attachedPic
        })
      }
      for (let i = 0; i < task.formatContext.streamGroups.length; i++) {
        const group = task.formatContext.streamGroups[i] as AVStreamGroup
        streamGroups.push({
          index: group.index,
          id: group.id,
          type: group.type,
          params: group.params,
          metadata: group.metadata,
          disposition: group.disposition,
          streams: group.streams.map((stream) => {
            return streams.find((s) => s.id === stream.id)
          })
        })
      }
      return {
        metadata: task.formatContext.metadata,
        format: task.realFormat,
        chapters: task.formatContext.chapters,
        programs: task.formatContext.programs,
        streams,
        streamGroups
      }
    }
    else {
      logger.fatal('task not found')
    }
  }

  public async bufferedCue(taskId: string, streamIndex: number, timeSeconds: number, clusterOffset: number, length: number, relativePosition?: number) {
    const task = this.tasks.get(taskId)
    if (task?.realFormat === AVFormat.MATROSKA) {
      const packet = (task.formatContext.iformat as IMatroskaFormat).bufferedCuePacket(streamIndex, timeSeconds, clusterOffset, relativePosition)
      if (packet && packet !== 'buffered') {
        return { packet }
      }
      // The next keyframe may still be in the reader's read-ahead window, before demux.
      const reader = task.ioReader
      const start = Number(BigInt(clusterOffset) - reader.getPos()) + reader.getPointer()
      const end = reader.getPointer() + reader.remainingLength()
      if (start >= 0 && start < end && length > 0) {
        return { cluster: reader.getBuffer().slice(start, Math.min(end, start + Math.min(length, 512 * 1024))) }
      }
      return packet
    }
  }

  // A bitmap seek may reconstruct several earlier compositions before
  // reaching the visible one. Report only work already queued or indexed.
  // Waiting for the next sparse subtitle would stall a paused video.
  private packetReply(task: SelfTask, request: RpcMessage, index: number, packet: pointer<AVPacketRef> | AVPacketSerialize) {
    if (request.params?.bitmapBacklog) {
      if (task.subtitleReplay.get(index)?.length || task.cacheAVPackets.get(index)?.length
        || task.realFormat === AVFormat.MATROSKA
          && (task.formatContext.iformat as IMatroskaFormat).hasIndexedSubtitle(task.formatContext, index)) {
        return { bufferedSubtitle: packet }
      }
      // Format probing can buffer seconds of interleaved video. A later
      // clear in that buffer cannot be pulled until the video advances.
      // Let the renderer decide whether it belongs to the current display.
      const next = task.formatContext.interval.packetBuffer.find((p) => p.streamIndex === index)
      if (next) {
        return {
          bufferedSubtitle: packet,
          nextSubtitleTime: avRescaleQ2(next.pts, addressof(next.timeBase), AV_MILLI_TIME_BASE_Q)
        }
      }
    }
    return packet
  }

  private replyAVPacket(task: SelfTask, ipcPort: IPCPort, request: RpcMessage, avpacket: pointer<AVPacketRef>) {
    if (isWorker() && !cheapConfig.USE_THREADS && isPointer(avpacket)) {
      const data = serializeAVPacket(avpacket)
      const transfer = [data.data.buffer]
      if (data.sideData.length) {
        data.sideData.forEach((side) => {
          transfer.push(side.data.buffer)
        })
      }
      ipcPort.reply(request, this.packetReply(task, request, data.streamIndex, data), null, transfer)
      task.avpacketPool.release(avpacket)
      return
    }
    ipcPort.reply(request, request.params?.bitmapBacklog
      ? this.packetReply(task, request, avpacket.streamIndex, avpacket) : avpacket)
  }

  private packetBytes(packet: pointer<AVPacketRef>) {
    let bytes = packet.size
    for (let i = 0; i < packet.sideDataElems; i++) {
      bytes += Number(packet.sideData[i].size)
    }
    return bytes
  }

  // A paused or slow bitmap consumer must not pin the shared media heap.
  // Limit both packet count and actual bytes, including codec side data.
  private limitSubtitleQueue(task: SelfTask, index: number, minQueueLength: number) {
    const queue = task.cacheAVPackets.get(index)
    let bytes = task.subtitleQueueBytes.has(index)
      ? task.subtitleQueueBytes.get(index) + this.packetBytes(queue[queue.length - 1])
      : queue.reduce((total, packet) => total + this.packetBytes(packet), 0)
    while (queue.length > 1 && (bytes > 16 * 1024 * 1024 || queue.length > Math.max(1024, minQueueLength))) {
      const oldest = queue.shift()
      bytes -= this.packetBytes(oldest)
      task.avpacketPool.release(oldest)
    }
    task.subtitleQueueBytes.set(index, bytes)
  }

  private captionSample(task: SelfTask, packet: pointer<AVPacket>): ClosedCaptionSample | undefined {
    const stream = task.formatContext.streams[packet.streamIndex]
    if (packet.pts === NOPTS_VALUE_BIGINT || !stream || !packet.size) {
      return
    }
    const codec = stream.codecpar.codecId
    const encoding: CaptionEncoding = codec === AVCodecID.AV_CODEC_ID_H264 ? 'h264'
      : codec === AVCodecID.AV_CODEC_ID_HEVC ? 'hevc'
        : codec === AVCodecID.AV_CODEC_ID_VVC ? 'vvc'
          : codec === AVCodecID.AV_CODEC_ID_MPEG2VIDEO ? 'mpeg2'
            : codec === AVCodecID.AV_CODEC_ID_AV1 ? 'av1'
              : codec === AVCodecID.AV_CODEC_ID_EIA_608 ? 'quicktime' : undefined
    const side = getAVPacketSideData(packet, AVPacketSideDataType.AV_PKT_DATA_A53_CC)
    if (!encoding && !side) {
      return
    }
    let size = 0
    if (!side && (encoding === 'h264' || encoding === 'hevc' || encoding === 'vvc')
      && !(packet.flags & AVPacketFlags.AV_PKT_FLAG_H26X_ANNEXB)
      && !(stream.codecpar.flags & AVCodecParameterFlags.AV_CODECPAR_FLAG_H26X_ANNEXB)) {
      const field = encoding === 'h264' ? 4 : encoding === 'hevc' ? 21 : 0
      if (stream.codecpar.extradataSize > field && stream.codecpar.extradata) {
        const value = stream.codecpar.extradata[field]
        size = ((encoding === 'vvc' ? value >> 1 : value) & 3) + 1
      }
      else {
        size = 4
      }
    }
    const data = side ? extractClosedCaptions(mapUint8Array(side.data, side.size), 'cc_data')
      : extractClosedCaptions(getAVPacketData(packet), encoding, size)
    if (data) {
      return {
        data, source: stream.id,
        time: Number(avRescaleQ2(packet.pts, addressof(packet.timeBase), AV_MILLI_TIME_BASE_Q))
      }
    }
  }

  private sendCaptions(task: SelfTask, frames: ClosedCaptionSample[], reset = false) {
    if (!reset && frames.length) {
      frames = task.captionReplay.append(frames)
    }
    if (!reset && !frames.length) {
      return
    }
    task.controlIPCPort?.notify('closedCaptions', { taskId: task.taskId, frames, reset })
  }

  private observeCaptions(task: SelfTask, packet: pointer<AVPacketRef>) {
    const stream = task.formatContext.streams[packet.streamIndex]
    if (stream.codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_VIDEO
      && stream.codecpar.codecId !== AVCodecID.AV_CODEC_ID_EIA_608) {
      return
    }
    const time = packet.dts !== NOPTS_VALUE_BIGINT ? packet.dts : packet.pts
    if (time === NOPTS_VALUE_BIGINT) {
      return
    }
    const dts = Number(avRescaleQ2(time, addressof(packet.timeBase), AV_MILLI_TIME_BASE_Q))
    task.captionReplay ??= new CaptionReplay()
    if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
      task.captionReplay.advance(dts)
    }
    const sample = this.captionSample(task, packet)
    if (sample) {
      task.captionCarrier = true
    }
    if (!task.captions.has(stream.id)) {
      if (!sample) {
        return
      }
      task.captions.set(stream.id, new CaptionOrder())
    }
    const ready = task.captions.get(stream.id).push(sample, dts)
    this.sendCaptions(task, ready)
  }

  private rememberSubtitle(task: SelfTask, packet: pointer<AVPacketRef>) {
    if (task.captions) {
      this.observeCaptions(task, packet)
    }
    if (!task.subtitleHistory || task.formatContext.streams[packet.streamIndex].codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE
      || packet.size <= 0 || packet.size > 4 * 1024 * 1024) {
      return
    }
    task.subtitleHistory.append(
      serializeAVPacket(packet),
      avRescaleQ2(packet.pts, addressof(packet.timeBase), AV_MILLI_TIME_BASE_Q),
      avRescaleQ2(packet.duration, addressof(packet.timeBase), AV_MILLI_TIME_BASE_Q)
    )
  }

  private clearSubtitleQueue(task: SelfTask, index: number) {
    const queue = task.cacheAVPackets.get(index)
    if (!queue) {
      return
    }
    queue.forEach((packet) => task.avpacketPool.release(packet))
    queue.length = 0
    task.subtitleReplay.delete(index)
    task.subtitleQueueBytes.delete(index)
    const request = task.cacheRequests.get(index)
    if (request) {
      task.cacheRequests.delete(index)
      task.rightIPCPorts.get(index).reply(request, IOError.AGAIN)
    }
  }

  public async setSubtitleDelays(taskId: string, delays: [number, number][]) {
    const task = this.tasks.get(taskId)
    if (task?.realFormat === AVFormat.MATROSKA || task?.realFormat === AVFormat.AVI || task?.realFormat === AVFormat.ISOBMFF) {
      const format = task.formatContext.iformat as IMatroskaFormat | IAviFormat | IIsobmffFormat
      format.setSubtitleDelays(delays)
    }
  }

  public async disconnectSubtitle(taskId: string, index: number) {
    const task = this.tasks.get(taskId)
    if (!task || task.formatContext.streams[index]?.codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
      return
    }
    this.clearSubtitleQueue(task, index)
    task.rightIPCPorts.get(index)?.destroy()
    task.rightIPCPorts.delete(index)
    task.cacheAVPackets.delete(index)
    task.streamIndexFlush.delete(index)
  }

  public async replaySubtitle(taskId: string, index: number, position: bigint): Promise<boolean> {
    const task = this.tasks.get(taskId)
    if (!task?.cacheAVPackets.has(index)) {
      return false
    }
    const stream = task.formatContext.streams[index]
    if (stream?.codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
      return false
    }
    const codec = stream.codecpar.codecId
    const format = codec === AVCodecID.AV_CODEC_ID_HDMV_PGS_SUBTITLE ? 'pgs'
      : codec === AVCodecID.AV_CODEC_ID_DVB_SUBTITLE ? 'dvb'
        : codec === AVCodecID.AV_CODEC_ID_DVB_TELETEXT ? 'teletext'
          : codec === AVCodecID.AV_CODEC_ID_ARIB_CAPTION ? 'arib'
            : codec === AVCodecID.AV_CODEC_ID_DVD_SUBTITLE ? 'vobsub' : 'text'
    const avi = task.realFormat === AVFormat.AVI && codec === AVCodecID.AV_CODEC_ID_XSUB
    const document = task.realFormat === AVFormat.ISOBMFF && task.formatContext.preserveSubtitleDocuments
      && (codec === AVCodecID.AV_CODEC_ID_MOV_TEXT || codec === AVCodecID.AV_CODEC_ID_TTML)
    const restore = task.lastSubtitleSeek > 0n && (avi || document && position < task.lastSubtitleSeek || task.realFormat === AVFormat.MATROSKA
      && (position < task.lastSubtitleSeek || format === 'pgs' || format === 'dvb'))
    if (!task.subtitleHistory && !restore) {
      return true
    }
    const running = restore && task.loop?.isStarted()
    if (running) {
      await task.loop.stopBeforeNextTick()
    }
    try {
      this.clearSubtitleQueue(task, index)
      const replay = task.subtitleHistory?.replay(index, position, format) ?? []
      if (restore) {
        const reader = task.formatContext.iformat as IMatroskaFormat | IAviFormat | IIsobmffFormat
        const seen = new Set(replay.map((packet) => packet.pos + '/' + packet.pts))
        const missing = await reader.readSubtitleWindow(task.formatContext, index, position, task.lastSubtitleSeek, seen)
        replay.unshift(...missing.filter((packet) => !seen.has(packet.pos + '/' + packet.pts)))
      }
      task.subtitleReplay.set(index, replay)
      return true
    }
    finally {
      if (running && !task.demuxEnded) {
        task.loop.start()
      }
    }
  }

  public async connectStreamTask(taskId: string, streamIndex: number, port: MessagePort, position?: bigint): Promise<boolean> {
    const task = this.tasks.get(taskId)
    if (task) {
      if (position != null && task.formatContext.streams[streamIndex]?.codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
        port.close()
        return false
      }
      if (position != null && task.rightIPCPorts.has(streamIndex)) {
        port.close()
        throw Error('Subtitle stream is already connected')
      }
      const ipcPort: IPCPort & { streamIndex?: number } = new IPCPort(port)

      task.cacheAVPackets.set(streamIndex, [])

      ipcPort.streamIndex = streamIndex
      ipcPort.on(REQUEST, async (request: RpcMessage) => {
        switch (request.method) {
          case 'cancelPull': {
            const pending = task.cacheRequests.get(ipcPort.streamIndex)
            if (pending) {
              task.cacheRequests.delete(ipcPort.streamIndex)
              ipcPort.reply(pending, IOError.AGAIN)
            }
            ipcPort.reply(request)
            break
          }
          case 'pull': {
            const replay = task.subtitleReplay.get(ipcPort.streamIndex)
            if (replay?.length) {
              ipcPort.reply(request, this.packetReply(task, request, ipcPort.streamIndex, replay.shift()))
              break
            }
            const cacheAVPackets = task.cacheAVPackets.get(ipcPort.streamIndex)
            if (cacheAVPackets.length) {
              if (request.params?.batchAudio && cheapConfig.USE_THREADS && ipcPort.streamIndex >= 0
                && task.formatContext.streams[ipcPort.streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
                const batch = takeAudioBatch(cacheAVPackets)
                if (batch) {
                  if (task.stats !== nullptr) {
                    task.stats.audioPacketQueueLength -= batch.length
                    task.stats.audioPacketBatches++
                  }
                  ipcPort.reply(request, batch)
                  break
                }
              }
              const avpacket = cacheAVPackets.shift()
              const bytes = task.subtitleQueueBytes.get(ipcPort.streamIndex)
              if (bytes != null) {
                task.subtitleQueueBytes.set(ipcPort.streamIndex, bytes - this.packetBytes(avpacket))
              }
              if (task.stats !== nullptr && avpacket > 0) {
                if (task.formatContext.streams[avpacket.streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
                  task.stats.audioPacketQueueLength--
                }
                else if (task.formatContext.streams[avpacket.streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
                  task.stats.videoPacketQueueLength--
                }
              }
              this.replyAVPacket(task, ipcPort, request, avpacket)
            }
            else {
              if (task.demuxEnded) {
                ipcPort.reply(request, IOError.END)
              }
              else {
                task.cacheRequests.set(ipcPort.streamIndex, request)
                if (task.loop && task.loop.isStarted()) {
                  task.loop.resetInterval()
                }
              }
            }
            break
          }
        }
      })
      task.rightIPCPorts.set(streamIndex, ipcPort)
      if (position != null) {
        try {
          if (!await this.replaySubtitle(taskId, streamIndex, position)) {
            throw Error('Subtitle stream unavailable')
          }
        }
        catch (error) {
          await this.disconnectSubtitle(taskId, streamIndex)
          throw error
        }
      }

      logger.debug(`connect stream ${streamIndex}, taskId: ${task.taskId}`)
      return task.rightIPCPorts.get(streamIndex) === ipcPort
    }
    else {
      port.close()
      logger.fatal('task not found')
      return false
    }
  }

  public async addPendingStream(taskId: string, streamIndex: number) {
    const task = this.tasks.get(taskId)
    if (task) {
      task.pendingAVPackets.set(streamIndex, [])
    }
    else {
      logger.fatal('task not found')
    }
  }

  public async changeConnectStream(taskId: string, newStreamIndex: number, oldStreamIndex: number, force: boolean = true, start: boolean = false) {
    const task = this.tasks.get(taskId)
    if (task) {

      if (newStreamIndex === oldStreamIndex) {
        return
      }

      let cache = task.cacheAVPackets.get(oldStreamIndex)
      const ipcPort = task.rightIPCPorts.get(oldStreamIndex)
      const request = task.cacheRequests.get(oldStreamIndex)

      if (!cache) {
        logger.warn(`oldStreamIndex ${oldStreamIndex} not found`)
      }

      await task.loop.stopBeforeNextTick()

      if (force) {
        if (!task.pendingAVPackets.has(newStreamIndex)) {
          array.each(cache, (avpacket) => {
            task.avpacketPool.release(avpacket)
          })
          cache.length = 0
        }
      }
      else {
        task.streamIndexFlush.set(newStreamIndex, true)
      }

      if (task.pendingAVPackets.has(newStreamIndex)) {
        task.pendingAVPackets.set(oldStreamIndex, cache)
        cache = task.pendingAVPackets.get(newStreamIndex)
        task.pendingAVPackets.delete(newStreamIndex)
      }
      if (task.formatContext.streams[newStreamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
        task.stats.audioPacketQueueLength = cache.length
      }
      else if (task.formatContext.streams[newStreamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
        task.stats.videoPacketQueueLength = cache.length
      }

      ipcPort.streamIndex = newStreamIndex

      task.cacheAVPackets.set(newStreamIndex, cache)
      task.rightIPCPorts.set(newStreamIndex, ipcPort)

      task.cacheAVPackets.delete(oldStreamIndex)
      task.subtitleQueueBytes.delete(oldStreamIndex)
      task.rightIPCPorts.delete(oldStreamIndex)

      if (request) {
        task.cacheRequests.set(newStreamIndex, request)
        task.cacheRequests.delete(oldStreamIndex)
      }

      if (!force || start) {
        task.loop.start()
      }

      logger.debug(`changed connect stream, new ${newStreamIndex}, old: ${oldStreamIndex}, force: ${force}, taskId: ${task.taskId}`)
    }
    else {
      logger.fatal('task not found')
    }
  }

  private async doDemux(task: SelfTask, minQueueLength: int32) {
    const avpacket = task.avpacketPool.alloc()

    let ret = await demux.readAVPacket(task.formatContext, avpacket)

    if (!ret) {

      if (defined(ENABLE_LOG_TRACE)) {
        logger.trace(`got packet, index: ${avpacket.streamIndex}, dts: ${avpacket.dts}, pts: ${avpacket.pts}, pos: ${
          avpacket.pos
        }, duration: ${avpacket.duration}, keyframe: ${(avpacket.flags & AVPacketFlags.AV_PKT_FLAG_KEY) ? 'true' : 'false'}`)
      }

      const streamIndex = avpacket.streamIndex

      assert(streamIndex !== NOPTS_VALUE)
      this.rememberSubtitle(task, avpacket)

      if (task.stats !== nullptr) {
        if (task.formatContext.streams[streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO
          && task.cacheAVPackets.has(streamIndex)
        ) {
          task.stats.audioPacketCount++
          task.stats.audioPacketBytes += static_cast<int64>(avpacket.size)
          if (task.stats.audioPacketCount > 1 && avpacket.dts > task.lastAudioDts) {
            const list = task.cacheAVPackets.get(streamIndex)
            if (list && list.length) {
              task.stats.audioEncodeFramerate = Math.round(avpacket.timeBase.den / avpacket.timeBase.num
                / (static_cast<int32>(avpacket.dts - list[0].dts) / list.length))
            }
            else {
              task.stats.audioEncodeFramerate = Math.round(avpacket.timeBase.den / avpacket.timeBase.num
                / static_cast<int32>(avpacket.dts - task.lastAudioDts))
            }
          }
          task.lastAudioDts = avpacket.dts
        }
        else if (task.formatContext.streams[streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO
          && task.cacheAVPackets.has(streamIndex)
        ) {
          task.stats.videoPacketCount++
          task.stats.videoPacketBytes += static_cast<int64>(avpacket.size)

          if (avpacket.flags & AVPacketFlags.AV_PKT_FLAG_KEY) {
            task.stats.keyFrameCount++
            if (task.stats.keyFrameCount > 1 && avpacket.pts > task.lastKeyFramePts) {
              task.stats.gop = task.gopCounter
              task.gopCounter = 1
              task.stats.keyFrameInterval = static_cast<int32>(avRescaleQ2(
                avpacket.pts - task.lastKeyFramePts,
                addressof(avpacket.timeBase),
                AV_MILLI_TIME_BASE_Q
              ))
            }
            task.lastKeyFramePts = avpacket.pts
          }
          else {
            task.gopCounter++
          }
          if (task.stats.videoPacketCount > 1 && avpacket.dts > task.lastVideoDts) {
            const list = task.cacheAVPackets.get(streamIndex)
            if (list && list.length) {
              task.stats.videoEncodeFramerate = Math.round(avpacket.timeBase.den / avpacket.timeBase.num
                / (static_cast<int32>(avpacket.dts - list[0].dts) / list.length))
            }
            else {
              task.stats.videoEncodeFramerate = Math.round(avpacket.timeBase.den / avpacket.timeBase.num
                / static_cast<int32>(avpacket.dts - task.lastVideoDts))
            }
          }
          task.lastVideoDts = avpacket.dts
        }
      }

      if (task.streamIndexFlush.get(streamIndex)) {
        const stream = task.formatContext.streams.find((stream) => {
          return stream.index === streamIndex
        })
        const ele = getAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_NEW_EXTRADATA)
        if (!ele && stream && stream.codecpar.extradataSize) {
          const data = avMalloc(reinterpret_cast<size>(stream.codecpar.extradataSize))
          memcpy(data, stream.codecpar.extradata, reinterpret_cast<size>(stream.codecpar.extradataSize))
          addAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_NEW_EXTRADATA, data, reinterpret_cast<size>(stream.codecpar.extradataSize))
        }
        task.streamIndexFlush.set(streamIndex, false)
      }

      if (task.cacheRequests.has(streamIndex)) {
        this.replyAVPacket(task, task.rightIPCPorts.get(streamIndex), task.cacheRequests.get(streamIndex), avpacket)
        task.cacheRequests.delete(streamIndex)
      }
      else {
        if (task.cacheAVPackets.has(streamIndex)) {
          task.cacheAVPackets.get(streamIndex).push(avpacket)
          if (task.stats !== nullptr) {
            if (task.formatContext.streams[streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
              task.stats.audioPacketQueueLength++
            }
            else if (task.formatContext.streams[streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
              task.stats.videoPacketQueueLength++
            }
          }
          if (task.formatContext.streams[streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
            this.limitSubtitleQueue(task, streamIndex, minQueueLength)
          }
        }
        else if (task.pendingAVPackets.has(streamIndex)) {
          const pending = task.pendingAVPackets.get(streamIndex)
          pending.push(avpacket)
          if (task.stats !== nullptr) {
            const type = task.formatContext.streams[streamIndex].codecpar.codecType
            while (pending.length) {
              const head = pending[0]
              const time = avRescaleQ2(head.pts, addressof(head.timeBase), AV_MILLI_TIME_BASE_Q)
              const currentTime = bigint.max(task.stats.audioCurrentTime, task.stats.videoCurrentTime)
              if (type === AVMediaType.AVMEDIA_TYPE_AUDIO
                && time >= currentTime
                || type === AVMediaType.AVMEDIA_TYPE_VIDEO
                  && time >= currentTime
                || (type !== AVMediaType.AVMEDIA_TYPE_AUDIO && type !== AVMediaType.AVMEDIA_TYPE_VIDEO)
                  && pending.length <= minQueueLength
              ) {
                break
              }
              task.avpacketPool.release(pending.shift())
            }
          }
          else {
            if (pending.length > minQueueLength) {
              task.avpacketPool.release(pending.shift())
            }
          }
        }
        else {
          if (task.rightIPCPorts.has(STREAM_INDEX_ALL)) {
            if (task.cacheRequests.has(STREAM_INDEX_ALL)) {
              this.replyAVPacket(task, task.rightIPCPorts.get(STREAM_INDEX_ALL), task.cacheRequests.get(STREAM_INDEX_ALL), avpacket)
              task.cacheRequests.delete(STREAM_INDEX_ALL)
            }
            else {
              task.cacheAVPackets.get(STREAM_INDEX_ALL).push(avpacket)
            }
          }
          else {
            task.avpacketPool.release(avpacket)
          }
        }
      }
    }
    else {
      task.avpacketPool.release(avpacket)
      task.captions?.forEach((order) => this.sendCaptions(task, order.flush()))
      if (ret !== IOError.END && ret !== IOError.ABORT) {
        task.controlIPCPort.notify('demuxError', {
          code: ret
        })
        logger.error(`demux error, ret: ${ret}, taskId: ${task.taskId}`)
      }
      for (let streamIndex of task.cacheRequests.keys()) {
        const cacheAVPackets = task.cacheAVPackets.get(streamIndex)
        if (!cacheAVPackets.length) {
          task.rightIPCPorts.get(streamIndex).reply(task.cacheRequests.get(streamIndex), IOError.END)
          task.cacheRequests.delete(streamIndex)
        }
      }
    }

    return ret
  }

  private doAttachedPicture(task: SelfTask) {
    task.cacheAVPackets.forEach((list, streamIndex) => {
      const stream = task.formatContext.streams.find((stream) => {
        return stream.index === streamIndex
      })
      if ((stream.disposition & AVDisposition.ATTACHED_PIC) && stream.attachedPic) {
        const avpacket = task.avpacketPool.alloc()
        refAVPacket(avpacket, stream.attachedPic)
        list.push(avpacket)
        list.push(IOError.END as pointer<AVPacketRef>)
        if (task.stats !== nullptr) {
          task.stats.videoPacketQueueLength = 1
        }
      }
    })
  }

  public async setPrefetchEnabled(taskId: string, enabled: boolean) {
    const task = this.tasks.get(taskId)
    if (task) {
      task.prefetchSuspended = !enabled
      if (enabled && task.loop?.isStarted()) {
        task.loop.resetInterval()
      }
    }
  }

  public async startDemux(taskId: string, isLive: boolean, minQueueLength: int32) {
    const task = this.tasks.get(taskId)
    if (task) {
      // mpegts 最小 20
      minQueueLength = Math.max(minQueueLength, task.format === AVFormat.MPEGTS ? 20 : 10)

      if (task.loop) {
        task.loop.destroy()
      }
      const media = task.formatContext.streams.some((stream) => stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO
        || stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO)
      if ((media || isLive && task.ioloaderOptions?.subtitleChannel)
        && task.formatContext.streams.some((stream) => stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_SUBTITLE)) {
        task.subtitleHistory ??= new SubtitlePacketHistory()
      }
      const maximum = cheapConfig.HEAP_MAXIMUM * 65536
      const budget = new PrefetchBudget(maximum)
      const readHeap = () => Memory.buffer.byteLength < maximum * 0.65 ? 0 : Allocator.getUsedBytes?.()
      const readPackets = () => {
        let bytes = 0
        for (const queues of [task.cacheAVPackets, task.pendingAVPackets]) {
          for (const packets of queues.values()) {
            for (const packet of packets) {
              if (packet <= 0) {
                continue
              }
              bytes += this.packetBytes(packet)
            }
          }
        }
        return bytes
      }
      // Waiting for a distant caption must not force a suspended media
      // source to download the whole gap or bypass the shared heap budget.
      const prefetchBlocked = () => {
        let demanded = false
        task.cacheRequests.forEach((request, index) => {
          if (!media || index === STREAM_INDEX_ALL
            || task.formatContext.streams[index].codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
            demanded = true
          }
        })
        return (!demanded && task.prefetchSuspended) || budget.shouldWait(Date.now(), demanded, readHeap, readPackets)
      }
      task.loop = new LoopTask(async () => {
        if (prefetchBlocked()) {
          task.loop.emptyTask()
          return
        }
        if (!isLive) {
          let canDo = false
          let isMaxQueue = false
          task.cacheAVPackets.forEach((list, streamIndex) => {
            const stream = task.formatContext.streams.find((stream) => {
              return stream.index === streamIndex
            })
            if (list.length < minQueueLength
              && (stream.codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE
                && !(stream.disposition & AVDisposition.ATTACHED_PIC)
                || !media || task.cacheAVPackets.size === 1
              )
            ) {
              canDo = true
            }
            if (list.length > Math.max(minQueueLength * 2, MAX_QUEUE_LENGTH_DEFAULT)) {
              isMaxQueue = true
            }
          })

          if (!canDo || isMaxQueue) {
            task.loop.emptyTask()
            return
          }
        }
        const ret = await this.doDemux(task, minQueueLength)
        if (ret) {
          task.demuxEnded = true
          logger.info(`demuxer ended, taskId: ${task.taskId}`)
          task.loop.stop()
        }
      }, 0, 0, true, false)

      if (isLive && media && task.cacheAVPackets.size) {
        while (true) {
          let done = false
          task.cacheAVPackets.forEach((list, streamIndex) => {
            if (list.length >= minQueueLength) {
              done = true
            }
          })
          if (!done && !prefetchBlocked()) {
            const ret = await this.doDemux(task, minQueueLength)
            if (ret) {
              task.demuxEnded = true
              return
            }
          }
          else {
            break
          }
        }
      }

      this.doAttachedPicture(task)

      task.loop.start()

      logger.debug(`start demux loop, taskId: ${task.taskId}`)
    }
    else {
      logger.fatal('task not found')
    }
  }

  private async captionPreroll(task: SelfTask, timestamp: int64, flags: int32, streamIndex: int32) {
    const target = Number(timestamp)
    if (!task.captions || !Number.isSafeInteger(target) || target <= 0 || flags & AVSeekFlags.BYTE) {
      return
    }
    if (task.captionReplay?.covers(target)) {
      return task.captionReplay
    }
    const context = task.formatContext
    if (task.isLive || (flags & (AVSeekFlags.TIMESTAMP | AVSeekFlags.ANY))
      || !(context.ioReader.flags & IOFlags.SEEKABLE) || context.ioReader.flags & (IOFlags.SLICE | IOFlags.ABORT)
      || !(task.captionCarrier || context.streams.some((stream) => stream.metadata.captionServices?.length
        || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_EIA_608))) {
      return
    }
    // Decode the transport only. Avoid a second source, decoding old video,
    // or an extra range request for ordinary media with no CC service.
    const start = bigint.max(0n, timestamp - 20000n)
    const result = await demux.seek(context, streamIndex, start, flags)
    if (result < 0n) {
      return
    }
    const replay = new CaptionReplay()
    const packet = task.avpacketPool.alloc() as pointer<AVPacketRef>
    let bytes = 0
    try {
      for (let count = 0; count < 8192 && bytes < 32 * 1024 * 1024; count++) {
        if (context.ioReader.flags & IOFlags.ABORT) {
          break
        }
        const ret = await demux.readAVPacket(context, packet)
        if (ret < 0) {
          if (ret === IOError.END) {
            replay.advance(target)
          }
          break
        }
        bytes += packet.size
        const stream = context.streams[packet.streamIndex]
        const video = stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO
        if (!video && stream.codecpar.codecId !== AVCodecID.AV_CODEC_ID_EIA_608) {
          continue
        }
        const sample = this.captionSample(task, packet)
        if (sample) {
          replay.append([sample])
        }
        const clock = packet.dts !== NOPTS_VALUE_BIGINT ? packet.dts : packet.pts
        if (video && clock !== NOPTS_VALUE_BIGINT) {
          const dts = Number(avRescaleQ2(clock, addressof(packet.timeBase), AV_MILLI_TIME_BASE_Q))
          replay.advance(dts)
          if (dts > target) {
            break
          }
        }
      }
      return replay
    }
    finally {
      task.avpacketPool.release(packet)
    }
  }

  public async seek(taskId: string, timestamp: int64, flags: int32, streamIndex: int32 = -1): Promise<int64> {
    const task = this.tasks.get(taskId)
    if (task) {
      if (task.loop) {
        await task.loop.stopBeforeNextTick()
        const replay = await this.captionPreroll(task, timestamp, flags, streamIndex)
        let ret: int32 | int64 = await demux.seek(task.formatContext, streamIndex, timestamp, flags)
        if (ret >= 0n) {
          function resetList(list: pointer<AVPacketRef>[]) {
            array.each(list, (avpacket) => {
              if (task.formatContext.ioReader.flags & IOFlags.SLICE) {
                const newSideData = getAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_NEW_EXTRADATA)
                const stream = task.formatContext.streams[avpacket.streamIndex]
                if (!stream.sideData[AVPacketSideDataType.AV_PKT_DATA_NEW_EXTRADATA] && newSideData) {
                  stream.sideData[AVPacketSideDataType.AV_PKT_DATA_NEW_EXTRADATA] = mapUint8Array(newSideData.data, newSideData.size).slice()
                }
              }
              task.avpacketPool.release(avpacket)
            })
            list.length = 0
          }

          task.cacheAVPackets.forEach(resetList)
          task.pendingAVPackets.forEach(resetList)
          task.lastSubtitleSeek = timestamp
          if (task.captions) {
            task.captions.clear()
            task.captionReplay = replay ?? new CaptionReplay()
            if (task.captionCarrier || replay) {
              this.sendCaptions(task, replay?.restore(Number(timestamp)) ?? [], true)
            }
          }
          task.subtitleHistory?.clear()
          task.subtitleReplay.clear()
          task.subtitleQueueBytes.clear()

          if (task.stats !== nullptr) {
            // 判断当前 task 处理的 stream 来重置
            task.cacheAVPackets.forEach((list, streamIndex) => {
              const stream = task.formatContext.streams.find((stream) => {
                return stream.index === streamIndex
              })
              if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
                task.stats.audioPacketQueueLength = 0
              }
              else if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
                task.stats.videoPacketQueueLength = 0
              }
            })
          }

          const avpacket = task.avpacketPool.alloc() as pointer<AVPacketRef>

          while (true) {
            ret = await demux.readAVPacket(task.formatContext, avpacket)
            if (ret >= 0) {
              this.rememberSubtitle(task, avpacket)
            }
            if (ret < 0 || task.cacheAVPackets.has(avpacket.streamIndex)) {
              break
            }
          }

          if (ret >= 0) {
            task.demuxEnded = false
            const streamIndex = avpacket.streamIndex
            task.cacheAVPackets.get(streamIndex).push(avpacket)

            if (task.stats !== nullptr) {
              if (task.formatContext.streams[avpacket.streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
                task.stats.audioPacketQueueLength++
              }
              else if (task.formatContext.streams[avpacket.streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
                task.stats.videoPacketQueueLength++
              }
            }
            this.doAttachedPicture(task)
            task.loop.start()
            if (task.formatContext.streams[streamIndex].codecpar.codecType === AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
              return timestamp
            }
            return avRescaleQ2(bigint.max(avpacket.pts, 0n), addressof(avpacket.timeBase), AV_MILLI_TIME_BASE_Q)
          }
          else {

            logger.warn(`got first packet failed after seek, taskId: ${task.taskId}`)

            task.avpacketPool.release(avpacket)
            task.demuxEnded = true
            return timestamp
          }
        }
        else {
          task.loop.start()
        }
        return ret
      }
      else {

        logger.info('seek before demux loop start')

        let ret = await demux.seek(task.formatContext, -1, timestamp, flags)
        if (ret >= 0n) {
          task.lastSubtitleSeek = timestamp
        }
        if (ret < 0) {
          return ret
        }
        return timestamp
      }
    }
  }

  /**
   * 裁剪 avpacket 队列大小
   *
   * @param taskId
   * @param max （毫秒）
   */
  public async croppingAVPacketQueue(taskId: string, max: int64) {
    const task = this.tasks.get(taskId)
    if (task) {

      let croppingMax = max

      const indexes: Map<number, number> = new Map()

      function hasSps(avpacket: pointer<AVPacketRef>, codecId: AVCodecID) {
        if (!(avpacket.flags & AVPacketFlags.AV_PKT_FLAG_KEY)) {
          return false
        }
        let hasNewSps = getAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_NEW_EXTRADATA) !== nullptr
        if (!hasNewSps && (avpacket.flags & AVPacketFlags.AV_PKT_FLAG_H26X_ANNEXB)) {
          if (codecId === AVCodecID.AV_CODEC_ID_H264) {
            hasNewSps = !!h264.generateAnnexbExtradata(getAVPacketData(avpacket))
          }
          else if (codecId === AVCodecID.AV_CODEC_ID_HEVC) {
            hasNewSps = !!hevc.generateAnnexbExtradata(getAVPacketData(avpacket))
          }
          else if (codecId === AVCodecID.AV_CODEC_ID_VVC) {
            hasNewSps = !!vvc.generateAnnexbExtradata(getAVPacketData(avpacket))
          }
        }
        return hasNewSps
      }

      const cacheAVPackets: Map<number, pointer<AVPacketRef>[]> = new Map()
      task.cacheAVPackets.forEach((list, streamIndex) => {
        if (task.formatContext.streams[streamIndex].codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
          cacheAVPackets.set(streamIndex, list)
        }
      })
      task.pendingAVPackets.forEach((list, streamIndex) => {
        if (task.formatContext.streams[streamIndex].codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
          cacheAVPackets.set(streamIndex, list)
        }
      })

      // 先处理视频
      cacheAVPackets.forEach((list, streamIndex) => {
        const codecType = task.formatContext.streams[streamIndex].codecpar.codecType
        const codecId = task.formatContext.streams[streamIndex].codecpar.codecId
        if (codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
          const lastDts = list[list.length - 1].dts
          let i = list.length - 2
          for (i = list.length - 2; i >= 0; i--) {
            if ((list[i].flags & AVPacketFlags.AV_PKT_FLAG_KEY)) {
              if (avRescaleQ2(lastDts - list[i].dts, addressof(list[i].timeBase), AV_MILLI_TIME_BASE_Q) >= max) {
                croppingMax = bigint.max(croppingMax, avRescaleQ2(lastDts - list[i].dts, addressof(list[i].timeBase), AV_MILLI_TIME_BASE_Q))
                break
              }
            }
          }
          if (codecId === AVCodecID.AV_CODEC_ID_H264
            || codecId === AVCodecID.AV_CODEC_ID_HEVC
            || codecId === AVCodecID.AV_CODEC_ID_VVC
          ) {
            if (i > 0 && !hasSps(list[i], codecId)) {
              for (let j = i - 1; j > 0; j--) {
                if ((list[j].flags & AVPacketFlags.AV_PKT_FLAG_KEY)) {
                  // 前面有新的 sps，裁剪到最新的 sps 处
                  if (hasSps(list[j], codecId)) {
                    croppingMax = bigint.max(croppingMax, avRescaleQ2(lastDts - list[j].dts, addressof(list[j].timeBase), AV_MILLI_TIME_BASE_Q))
                    i = j
                    break
                  }
                }
              }
            }
          }
          if (i > 0) {
            indexes.set(streamIndex, i)
          }
        }
      })

      // 再处理非视频，裁剪到视频处
      cacheAVPackets.forEach((list, streamIndex) => {
        const codecType = task.formatContext.streams[streamIndex].codecpar.codecType
        if (codecType !== AVMediaType.AVMEDIA_TYPE_VIDEO) {
          const lastDts = list[list.length - 1].dts
          let i = list.length - 2
          for (i = list.length - 2; i >= 0; i--) {
            // 使用视频的裁剪时间
            if (avRescaleQ2(lastDts - list[i].dts, addressof(list[i].timeBase), AV_MILLI_TIME_BASE_Q) >= croppingMax) {
              break
            }
          }
          if (i >= 0) {
            indexes.set(streamIndex, i)
          }
        }
      })
      // 判断所有流是否都支持裁剪
      if (indexes.size === cacheAVPackets.size) {
        indexes.forEach((index, streamIndex) => {

          const list = cacheAVPackets.get(streamIndex)
          list.splice(0, index).forEach((avpacket) => {
            task.avpacketPool.release(avpacket)
          })

          const codecType = task.formatContext.streams[streamIndex].codecpar.codecType

          if (task.stats !== nullptr) {
            if (codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
              task.stats.audioPacketQueueLength = list.length
            }
            else if (codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
              task.stats.videoPacketQueueLength = list.length
            }
          }
        })
      }
    }
  }

  public async setAVStreamDiscard(taskId: string, streamIndex: int32, discard: int32) {
    const task = this.tasks.get(taskId)
    if (task) {
      const stream = task.formatContext.getStreamByIndex(streamIndex)
      if (stream) {
        stream.discard = discard
      }
    }
  }

  public async stop(taskId: string) {
    const task = this.tasks.get(taskId)
    if (task) {
      task.formatContext.ioReader.flags |= IOFlags.ABORT
    }
  }

  public async registerTask(options: DemuxTaskOptions): Promise<number> {
    if (this.tasks.has(options.taskId)) {
      return errorType.INVALID_OPERATE
    }
    return this.createTask(options)
  }

  public async unregisterTask(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId)
    if (task) {
      if (task.ioReader && (task.ioReader.flags & IOFlags.NETWORK)) {
        task.ioReader.abort()
      }
      if (task.loop) {
        await task.loop.stopBeforeNextTick()
        task.loop.destroy()
      }

      task.cacheAVPackets.forEach((list) => {
        list.forEach((avpacket) => {
          task.avpacketPool.release(avpacket)
        })
      })
      task.pendingAVPackets.forEach((list) => {
        list.forEach((avpacket) => {
          task.avpacketPool.release(avpacket)
        })
      })

      task.cacheRequests.forEach((request, streamId) => {
        task.rightIPCPorts.get(streamId).reply(request, IOError.END)
      })
      task.cacheRequests.clear()

      await task.formatContext.destroy()

      if (!task.mainTaskId) {
        task.leftIPCPort.destroy()
        if (task.controlIPCPort) {
          task.controlIPCPort.destroy()
        }
      }
      task.rightIPCPorts.forEach((ipcPort) => {
        ipcPort.destroy()
      })
      task.rightIPCPorts.clear()

      if (task.iBuffer) {
        avFree(task.iBuffer)
        task.iBuffer = nullptr
      }
      if (task.oBuffer) {
        avFree(task.oBuffer)
        task.oBuffer = nullptr
      }
      this.tasks.delete(taskId)
      logger.debug(`unregisterTask task, taskId: ${taskId}`)
    }
  }
}
