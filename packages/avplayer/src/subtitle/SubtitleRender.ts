/*
 * libmedia subtitle render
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

import AssRender from './AssRender'
import { BitmapRender } from './BitmapRender'
import AssDialogueBuffer from './AssDialogueBuffer'
import BitmapSubtitleBuffer from './BitmapSubtitleBuffer'
import SubtitlePacketReader from './SubtitlePacketReader'
import TextSubtitleBuffer, { type TextSubtitleCue } from './TextSubtitleBuffer'
import { type AssEvent, AssEventType, ass } from '@libmedia/avformat/internal'
import { parseEffect } from 'ass-compiler/src/parser/effect'
import { parseText } from 'ass-compiler/src/parser/text'

import {
  SubtitleDecoder
} from '@libmedia/avcodec'

import type {
  AVPacketSerialize
} from '@libmedia/avutil'
import {
  AVSubtitleType,
  AVCodecID,
  type AVPacketPool,
  type AVPacketRef,
  type AVCodecParameters,
  AVPacketPoolImpl,
  avRescaleQ2,
  destroyAVPacket,
  AVPacketSideDataType,
  getAVPacketSideData,
  unserializeAVPacket
} from '@libmedia/avutil'

import {
  AV_MILLI_TIME_BASE_Q
} from '@libmedia/avutil/internal'

import {
  logger,
  text,
  object,
  time,
  is
} from '@libmedia/common'

import {
  LoopTask
} from '@libmedia/common/timer'

import {
  IOError
} from '@libmedia/common/io'

import {
  mapUint8Array,
  type List,
  type Mutex
} from '@libmedia/cheap'

import {
  IPCPort
} from '@libmedia/common/network'

export interface SubtitleRenderOptions {
  delegateBitmapSubtitles?: boolean
  documentFormat?: 'ttml' | 'tx3g'
  delay?: int64
  getCurrentTime: () => int64
  avpacketList?: pointer<List<pointer<AVPacketRef>>>
  avpacketListMutex?: pointer<Mutex>
  codecpar: pointer<AVCodecParameters>
  dom: HTMLElement
  container: HTMLElement
  videoWidth: int32
  videoHeight: int32
}

const WebVttReplace = [
  {
    reg: /<i>/g,
    value: '{\\i1}'
  },
  {
    reg: /<\/i>/g,
    value: '{\\i0}'
  },
  {
    reg: /<b>/g,
    value: '{\\b1}'
  },
  {
    reg: /<\/b>/g,
    value: '{\\b0}'
  },
  {
    reg: /<u>/g,
    value: '{\\u1}'
  },
  {
    reg: /<\/u>/g,
    value: '{\\u0}'
  },
  {
    reg: /{/g,
    value: '\\{'
  },
  {
    reg: /}/g,
    value: '\\}'
  },
  {
    reg: /&gt;/g,
    value: '>'
  },
  {
    reg: /&lt;/g,
    value: '<'
  },
  {
    reg: /&lrm;/g,
    value: ''
  },
  {
    reg: /&rlm;/g,
    value: ''
  },
  {
    reg: /&amp;/g,
    value: '&'
  },
  {
    reg: /&nbsp;/g,
    value: '\\h'
  },
  {
    reg: /(<br\s*\/?>)|\n>/g,
    value: '\\N'
  }
]

export function parseEvent(formats: string[], event: string) {
  const [ , key, value ] = event.match(/^(\w+?)\s*:\s*(.*)/i)

  let type: AssEventType = AssEventType.NONE

  switch (key) {
    case 'Comment':
      type = AssEventType.Comment
      break
    case 'Dialogue':
      type = AssEventType.Dialogue
      break
    case 'Command':
      type = AssEventType.Command
      break
    case 'Movie':
      type = AssEventType.Movie
      break
    case 'Picture':
      type = AssEventType.Picture
      break
    case 'Sound':
      type = AssEventType.Sound
      break
  }

  const fields = ass.parseEventLine(formats, value)

  const result: Partial<AssEvent> = {
    type
  }
  for (let i = 0; i < fields.length; i++) {
    result[formats[i]] = fields[i]

    const fmt = formats[i]
    const fld = fields[i].trim()
    switch (fmt) {
      case 'Layer':
      case 'MarginL':
      case 'MarginR':
      case 'MarginV':
        result[fmt] = +fld
        break
      case 'Start':
      case 'End':
        result[fmt] = time.hhColonDDColonSSDotMill2Int64(fld)
        break
      case 'Effect':
        result[fmt] = parseEffect(fld)
        break
      case 'Text':
        result[fmt] = parseText(fld)
        break
      default:
        result[fmt] = fld
    }
  }
  return result as AssEvent
}


export default class SubtitleRender {

  private decoder: SubtitleDecoder

  private loop: LoopTask

  private demuxer2SubtitleRenderChannels: Map<string, MessageChannel>
  private leftPorts: Map<string, IPCPort>
  private currentPort: string

  private render: AssRender | BitmapRender

  private queue: AssEvent[]

  private ended: boolean

  private options: SubtitleRenderOptions

  private packets = new SubtitlePacketReader()

  private formats: string[]

  private avpacketPool: AVPacketPool

  private delay: int64

  private textCues = new TextSubtitleBuffer()
  private textTrack = false
  private visibleText?: readonly TextSubtitleCue[]
  private delegatedText = false
  private active = false
  private assDialogues = new AssDialogueBuffer()
  private bitmaps = new BitmapSubtitleBuffer()
  private bitmap = false
  private bitmapActive = false
  private delegatedAss = false
  private packetGeneration = 0
  private enabled = true

  constructor(options: SubtitleRenderOptions) {
    this.options = object.extend({}, options)
    this.ended = false
    this.queue = []
    this.delay = 0n
    this.demuxer2SubtitleRenderChannels = new Map()
    this.leftPorts = new Map()

    if (options.avpacketList) {
      this.avpacketPool = new AVPacketPoolImpl(accessof(options.avpacketList), options.avpacketListMutex)
    }

    this.createDecoder()
    this.createRenderer()

    this.loop = new LoopTask(() => {

      if (this.bitmap) {
        if (this.ended) {
          this.loop.stop()
        }
        else if (this.bitmaps.canPull()) {
          this.pull()
        }
        return
      }

      const currentTime = this.options.getCurrentTime() - this.delay
      if (this.render instanceof BitmapRender) {
        const scheduled = this.render.clear(currentTime)
        if (!this.ended && this.render.canPull()) {
          this.pull()
        }
        else if (this.ended && !scheduled) {
          this.loop.stop()
        }
        return
      }
      const hasActiveDialogues = this.textTrack ? this.renderText(currentTime) : this.render.clear(currentTime)
      if (!this.queue.length && this.ended && !hasActiveDialogues) {
        this.loop.stop()
        return
      }

      if (this.queue.length < 6 && !this.ended) {
        this.pull()
      }

      while (this.queue.length) {
        const event = this.queue[0]
        if (event.Start > currentTime) {
          break
        }
        if (!this.textTrack && event.End > currentTime && !this.delegatedAss && !this.delegatedText) {
          this.render.render(event)
        }
        this.queue.shift()
      }
    }, 0, 50, false)
  }

  private createRenderer() {
    this.render?.destroy()
    const { dom, container, videoWidth, videoHeight, codecpar } = this.options
    this.render = !this.bitmap && codecpar.codecId === AVCodecID.AV_CODEC_ID_HDMV_PGS_SUBTITLE
      ? new BitmapRender({ container, videoWidth, videoHeight })
      : new AssRender(dom, { container, videoWidth, videoHeight, header: this.getAssHeader(codecpar) })
  }

  private getAssHeader(codecpar: pointer<AVCodecParameters>) {
    let header = ''
    if ((codecpar.codecId === AVCodecID.AV_CODEC_ID_ASS || codecpar.codecId === AVCodecID.AV_CODEC_ID_SSA) && codecpar.extradataSize) {
      header = text.decode(mapUint8Array(codecpar.extradata, reinterpret_cast<size>(codecpar.extradataSize)))
      const lines = header.split(/\r?\n/)
      let hasEvent = false
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim()
        if (line === '[Events]') {
          hasEvent = true
        }
        if (/^Format:/.test(line) && hasEvent) {
          this.formats = ass.parseEventFormat(line.trim())
        }
      }
    }
    this.assDialogues.reset(header)
    return header
  }

  private createDecoder() {
    if (this.decoder) {
      this.decoder.close()
      this.decoder = null
    }
    const codecpar = this.options.codecpar
    const pgs = codecpar.codecId === AVCodecID.AV_CODEC_ID_HDMV_PGS_SUBTITLE
    const dvb = codecpar.codecId === AVCodecID.AV_CODEC_ID_DVB_SUBTITLE
    const teletext = codecpar.codecId === AVCodecID.AV_CODEC_ID_DVB_TELETEXT
    const arib = codecpar.codecId === AVCodecID.AV_CODEC_ID_ARIB_CAPTION
    const xsub = codecpar.codecId === AVCodecID.AV_CODEC_ID_XSUB
    this.bitmap = !!this.options.documentFormat || (pgs && !!this.options.delegateBitmapSubtitles) || dvb || arib || teletext || xsub
      || codecpar.codecId === AVCodecID.AV_CODEC_ID_DVD_SUBTITLE
    this.textTrack = !pgs && !this.bitmap && codecpar.codecId !== AVCodecID.AV_CODEC_ID_ASS && codecpar.codecId !== AVCodecID.AV_CODEC_ID_SSA
    if (xsub) {
      // The AVI bitmap format carries the original projection surface and
      // the fourcc selects an explicit (DXSA) or implicit (DXSB) palette alpha.
      const header = new Uint8Array(12)
      const view = new DataView(header.buffer)
      view.setUint32(0, codecpar.codecTag, true)
      view.setUint32(4, codecpar.width || this.options.videoWidth, true)
      view.setUint32(8, codecpar.height || this.options.videoHeight, true)
      this.bitmaps.open('xsub', header)
      return
    }
    if (this.bitmap) {
      this.bitmaps.open(
        this.options.documentFormat
        || (pgs ? 'pgs' : dvb ? 'dvb' : arib ? 'arib' : teletext ? 'teletext' : 'vobsub'),
        codecpar.extradataSize ? mapUint8Array(codecpar.extradata, reinterpret_cast<size>(codecpar.extradataSize)) : undefined
      )
      return
    }
    this.decoder = new SubtitleDecoder({
      onReceiveSubtitle: (subtitle) => {
        if (this.render instanceof BitmapRender) {
          this.render.render(subtitle)
          if (this.active) {
            this.render.clear(this.options.getCurrentTime() - this.delay)
          }
          return
        }
        for (let i = 0; i < subtitle.rects.length; i++) {
          const rect = subtitle.rects[i]
          if (rect.text == null) {
            continue
          }
          if (rect.type === AVSubtitleType.SUBTITLE_ASS) {
            const event = parseEvent(this.formats, rect.text)
            if (event.Start == null) {
              event.Start = subtitle.pts
            }
            if (event.End == null) {
              event.End = subtitle.pts + subtitle.duration
            }
            this.assDialogues.append(rect.text, event.End, this.options.getCurrentTime() - this.delay)
            this.queue.push(event)
          }
          else {
            const webvtt = rect.type === AVSubtitleType.SUBTITLE_WEBVTT
            this.textCues.append(
              subtitle.pts, subtitle.duration, rect.text, webvtt, this.options.getCurrentTime() - this.delay,
              rect.settings, rect.identifier
            )
            if (this.active && !this.loop.isStarted()) {
              this.renderText(this.options.getCurrentTime() - this.delay)
            }
            this.queue.push(webvtt
              ? this.webvtt2AssEvent(rect.text, subtitle.pts, subtitle.pts + subtitle.duration)
              : this.text2AssEvent(rect.text, subtitle.pts, subtitle.pts + subtitle.duration))
          }
        }
      }
    })
    this.decoder.open(this.options.codecpar)
  }

  private renderText(time: bigint) {
    if (!this.active || this.delegatedText || this.delegatedAss || !this.textTrack || !(this.render instanceof AssRender)) {
      return false
    }
    const cues = this.textCues.read(Number(time))
    if (cues !== this.visibleText) {
      this.visibleText = cues
      this.render.clearAll()
      for (const event of cues) {
        if (event.cue) {
          this.render.renderWebVtt(event.cue)
        }
        else {
          const start = BigInt(event.start), end = BigInt(event.end)
          this.render.render(event.webvtt ? this.webvtt2AssEvent(event.text, start, end) : this.text2AssEvent(event.text, start, end))
        }
      }
    }
    return !!cues.length
  }

  private text2AssEvent(text: string, start: int64, end: int64) {
    return {
      type: AssEventType.Dialogue,
      ReadOrder: 0,
      Layer: 0,
      Start: start,
      End: end,
      Style: 'Default',
      Name: '',
      MarginL: 0,
      MarginR: 0,
      MarginV: 0,
      Text: {
        raw: text,
        combined: text,
        parsed: [
          {
            tags: [],
            text: text,
            drawing: []
          }
        ]
      }
    }
  }

  private webvtt2AssEvent(text: string, start: int64, end: int64) {
    for (let i = 0; i < WebVttReplace.length; i++) {
      text = text.replace(WebVttReplace[i].reg, WebVttReplace[i].value)
    }
    return this.text2AssEvent(text, start, end)
  }

  private pull() {
    const currentPort = this.currentPort
    const generation = this.packetGeneration
    const request = this.packets.read<pointer<AVPacketRef> | AVPacketSerialize>(
      this.leftPorts.get(currentPort),
      (packet, buffered) => this.consumePacket(packet, currentPort, generation, buffered),
      this.bitmap ? () => this.options.getCurrentTime() - this.delay : undefined
    )
    if (this.bitmap && request) {
      return request.then(() => {
        if (generation === this.packetGeneration && this.bitmapActive && this.loop && this.bitmaps.draining()) {
          this.pull()
        }
      })
    }
    if (this.render instanceof BitmapRender && request) {
      // A seek can replay many PES fragments before the first active
      // display. Drain them without a timer tick per packet. Stop at the
      // first future composition, or when the slot is retired.
      return request.then(() => {
        if (generation === this.packetGeneration && this.active && !this.ended && this.loop
          && this.render instanceof BitmapRender && this.render.canPull()) {
          this.pull()
        }
      })
    }
    return request
  }

  private consumePacket(avpacket: pointer<AVPacketRef> | AVPacketSerialize, currentPort: string, generation: number, buffered: boolean) {
    if (is.object(avpacket)) {
      avpacket = unserializeAVPacket(avpacket as AVPacketSerialize, this.avpacketPool?.alloc()) as pointer<AVPacketRef>
    }
    const current = this.loop && currentPort === this.currentPort && generation === this.packetGeneration
    if (avpacket < 0) {
      if (current) {
        if (this.bitmap) {
          this.bitmaps.finish(avpacket !== IOError.END)
        }
        else if (avpacket === IOError.END) {
          this.decoder?.flush()
        }
        else {
          logger.debug(`SubtitleRender pull avpacket error, ret: ${avpacket}`)
        }
        this.ended = true
      }
    }
    else if (current) {
      avpacket.pts = avRescaleQ2(avpacket.pts, addressof(avpacket.timeBase), AV_MILLI_TIME_BASE_Q)
      avpacket.duration = avRescaleQ2(avpacket.duration, addressof(avpacket.timeBase), AV_MILLI_TIME_BASE_Q)
      let ret = 0
      if (this.bitmap) {
        if (avpacket.data && avpacket.size > 0) {
          let offset = 0
          if (this.options.documentFormat === 'ttml') {
            const field = getAVPacketSideData(avpacket, AVPacketSideDataType.AV_PKT_DATA_SUBTITLE_TIMELINE)
            if (field && Number(field.size) === 8) {
              const bytes = mapUint8Array(field.data, field.size)
              offset = Number(new DataView(bytes.buffer, bytes.byteOffset, 8).getBigInt64(0))
            }
          }
          this.bitmaps.append(
            avpacket.pts, avpacket.duration, mapUint8Array(avpacket.data, reinterpret_cast<size>(avpacket.size)),
            buffered && avpacket.pts <= this.options.getCurrentTime() - this.delay, offset
          )
        }
      }
      else {
        if (this.render instanceof BitmapRender) {
          avpacket.timeBase.num = 1
          avpacket.timeBase.den = 1000
        }
        ret = this.decoder.decode(avpacket)
      }
      if (this.avpacketPool) {
        this.avpacketPool.release(avpacket)
      }
      else {
        destroyAVPacket(avpacket)
      }
      if (ret < 0) {
        logger.debug(`SubtitleRender decode avpacket error, ret: ${avpacket}`)
        this.ended = true
      }
    }
    else {
      if (this.avpacketPool) {
        this.avpacketPool.release(avpacket)
      }
      else {
        destroyAVPacket(avpacket)
      }
    }
  }

  public getDemuxerPort(taskId: string) {
    if (this.demuxer2SubtitleRenderChannels.has(taskId)) {
      return this.demuxer2SubtitleRenderChannels.get(taskId).port1
    }
    const messageChannel = new MessageChannel()
    const ipcPort = new IPCPort(messageChannel.port2)
    this.demuxer2SubtitleRenderChannels.set(taskId, messageChannel)
    this.leftPorts.set(taskId, ipcPort)
    return messageChannel.port1
  }

  public start() {
    if (!this.enabled) {
      return
    }
    this.active = true
    this.bitmapActive = this.bitmap
    this.ended = false
    if (!this.loop.isStarted()) {
      this.loop.start()
    }
  }

  public setEnabled(enabled: boolean) {
    this.enabled = enabled
    this.stop()
  }

  public stop() {
    this.visibleText = undefined
    this.active = false
    this.bitmapActive = false
    this.loop.stop()
    this.render.clearAll()
  }

  public pause() {
    this.loop.stop()
  }

  public async beforeSeek() {
    this.pause()
    this.reset()
    await this.packets.cancel(this.leftPorts.get(this.currentPort))
  }

  public reset() {
    this.packetGeneration++
    this.active = false
    this.bitmapActive = false
    this.bitmaps.reset()
    // A seek must not reuse windows, palette entries or partial RLE data
    // from a later epoch. The demuxer will replay the acquisition point.
    if (this.render instanceof BitmapRender) {
      this.createDecoder()
    }
    this.queue.length = 0
    this.render.clearAll()
    this.assDialogues.reset()
    this.textCues.reset()
    this.visibleText = undefined
  }

  public readAssDialogues(generation: number, count: number) {
    if (!(this.render instanceof BitmapRender) && this.active && !this.ended && this.queue.length < 6) {
      this.pull()
    }
    return this.assDialogues.read(generation, count)
  }

  public readBitmapSubtitles(generation: number) {
    if (this.options.documentFormat) {
      return null
    }
    return this.readDelegatedSubtitles(generation)
  }

  public readDocumentSubtitles(generation: number) {
    if (!this.options.documentFormat) {
      return null
    }
    return this.readDelegatedSubtitles(generation)
  }

  private readDelegatedSubtitles(generation: number) {
    if (!this.bitmap || !this.loop) {
      return null
    }
    // Pausing stops the drawing loop, but a newly selected or sought cue
    // still has to reach the host even when the picture is stationary.
    if (this.bitmapActive && this.bitmaps.canPull()) {
      this.pull()
    }
    return this.bitmaps.read(generation)
  }

  public readTextSubtitles(mediaTimeMs: number, lookaheadMs: number, historyMs = 0) {
    const position = mediaTimeMs - Number(this.delay)
    if (this.textTrack && this.active && !this.ended && (this.queue.length < 6
      || this.queue.length < 256 && Number(this.queue[this.queue.length - 1].Start) < position + lookaheadMs)) {
      this.pull()
    }
    return this.textCues.read(position, lookaheadMs, historyMs)
  }

  public delegateText(enabled: boolean) {
    if (this.render instanceof BitmapRender || this.delegatedText === enabled) {
      return
    }
    this.delegatedText = enabled
    this.visibleText = undefined
    if (enabled) {
      this.render.clearAll()
    }
    else {
      this.renderText(this.options.getCurrentTime() - this.delay)
    }
  }

  public delegateAss(enabled: boolean) {
    if (this.render instanceof BitmapRender) {
      return
    }
    this.delegatedAss = enabled
    if (enabled) {
      this.render.clearAll()
    }
  }

  public reopenDecoder(codecpar: pointer<AVCodecParameters>) {
    this.reset()
    this.delegatedAss = false
    this.options.codecpar = codecpar
    this.createDecoder()
    this.createRenderer()
  }

  public updateVideoResolution(videoWidth: number, videoHeight: number) {
    if (videoWidth !== this.options.videoWidth || videoHeight !== this.options.videoHeight) {
      this.render.updateVideoResolution(videoWidth, videoHeight)
      this.options.videoWidth = videoWidth
      this.options.videoHeight = videoHeight
    }
  }

  public setDemuxTask(taskId: string) {
    this.currentPort = taskId
  }

  public destroy() {
    this.loop.destroy()
    this.loop = null
    this.leftPorts.forEach((port) => port.destroy())
    this.leftPorts.clear()
    this.demuxer2SubtitleRenderChannels.clear()
    this.queue.length = 0
    this.render.destroy()
    this.render = null
    this.decoder?.close()
    this.decoder = null
  }

  public setDelay(d: int64) {
    this.delay = d
    if (this.active) {
      const currentTime = this.options.getCurrentTime() - this.delay
      if (this.render instanceof BitmapRender) {
        this.render.clear(currentTime)
      }
      else {
        this.renderText(currentTime)
      }
    }
  }

  public getPreroll() {
    return this.textTrack ? 1000n : 0n
  }

  public getDelay() {
    return this.delay
  }
}
