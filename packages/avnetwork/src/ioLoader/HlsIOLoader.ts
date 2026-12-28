/*
 * libmedia hls loader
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

import { Sleep } from '@libmedia/common/timer'
import { AVMediaType, errorType, AVFormat } from '@libmedia/avutil'
import { object, logger, getTimestamp, url as urlUtil, is, AESWebDecryptor, AesMode, type Data } from '@libmedia/common'
import { IOError, type Uint8ArrayInterface } from '@libmedia/common/io'
import { Ext2Format } from '@libmedia/avutil/internal'

import type { IOLoaderAudioStreamInfo, IOLoaderOptions, IOLoaderSubtitleStreamInfo, IOLoaderVideoStreamInfo } from './IOLoader'
import IOLoader, { IOLoaderStatus } from './IOLoader'

import hlsParser from '@libmedia/avprotocol/m3u8/parser'
import type { MasterPlaylist, MediaPlaylist, Playlist, Segment } from '@libmedia/avprotocol/m3u8/types'
import type { FetchInfo } from './FetchIOLoader'
import FetchIOLoader from './FetchIOLoader'
import AESDecryptPipe from '../bsp/aes/AESDecryptPipe'
import { initSectionId, segmentIV, segmentRange, subtitleRenditionIndex, SubtitlePlaylistClock } from './hlsSegment'

function getFetchParams(info: FetchInfo) {
  const params: Data = {
    method: 'GET',
    headers: {},
    mode: 'cors',
    cache: 'default',
    referrerPolicy: 'no-referrer-when-downgrade'
  }
  if (info.httpOptions?.headers) {
    object.each(info.httpOptions.headers, (value, key) => {
      params.headers[key] = value
    })
  }

  if (info.httpOptions?.credentials) {
    params.credentials = info.httpOptions.credentials
  }

  if (info.httpOptions?.referrerPolicy) {
    params.referrerPolicy = info.httpOptions.referrerPolicy
  }
  return params
}

async function playlistWait(seconds: number, signal?: AbortSignal) {
  if (signal?.aborted) {
    return
  }
  const wait = new Sleep(seconds)
  const cancel = () => wait.stop()
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    await wait
  }
  finally {
    signal?.removeEventListener('abort', cancel)
  }
}

async function fetchMediaPlayList(url: string, info: FetchInfo, options: IOLoaderOptions, signal?: AbortSignal): Promise<MediaPlaylist> {
  let retryCount = 0
  while (!signal?.aborted) {
    try {
      const res = await fetch(url, { ...getFetchParams(info), signal })
      if (!res.ok) {
        await res.body?.cancel()
        throw new Error(`Playlist returned HTTP ${res.status}`)
      }
      const mediaPlayList = hlsParser(await res.text()) as MediaPlaylist
      if (options.isLive && !mediaPlayList.endlist && mediaPlayList.segments.length < 2) {
        const segments = mediaPlayList.segments
        const wait = segments.length ? segments[0].duration * (2 - segments.length) : 5
        logger.warn(`wait for min buffer time, now segments: ${segments.length}`)
        await playlistWait(wait, signal)
        retryCount = 0
        continue
      }
      return mediaPlayList
    }
    catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') {
        return null
      }
      if (retryCount >= options.retryCount) {
        throw error
      }
      retryCount++
      logger.error(`failed fetch m3u8 file, retry(${retryCount}/${options.retryCount})`)
      await playlistWait(options.retryInterval, signal)
    }
  }
  return null
}

class MediaLoader {

  private options: IOLoaderOptions
  private info: FetchInfo

  private mediaPlayList: MediaPlaylist

  private lastSequence: bigint = -1n

  private mediaListUrl: string

  private segmentIndex: number
  private currentSegment: Segment
  private subtitleClock?: SubtitlePlaylistClock

  public getSubtitleSegment() {
    this.subtitleClock ??= new SubtitlePlaylistClock()
    return this.subtitleClock.read(this.mediaPlayList.segments, this.currentSegment)
  }

  private loader: FetchIOLoader

  private keyMap: Map<string, ArrayBuffer>

  private currentIV: ArrayBuffer
  private currentKey: ArrayBuffer
  private aesDecryptPipe: AESDecryptPipe

  private loadedInit: string = null
  private isInitLoader: boolean

  private minBuffer: number
  private pendingBuffer: Uint8Array
  private magicAdded: boolean

  private sleep: Sleep
  private aborted: boolean

  private signal: AbortController

  constructor(options: IOLoaderOptions, info: FetchInfo, mediaListUrl?: string, mediaPlayList?: MediaPlaylist) {
    this.options = { ...options }
    this.info = info

    this.segmentIndex = 0
    this.keyMap = new Map()
    this.aborted = false

    if (mediaListUrl && mediaPlayList) {
      this.setMediaPlayList(mediaListUrl, mediaPlayList)
    }
  }

  public setMediaPlayList(mediaListUrl: string, mediaPlayList: MediaPlaylist) {

    if (this.options.isLive) {
      const current = this.currentSegment
      const matched = current ? mediaPlayList.segments.findIndex((segment) =>
        (current.programDateTime && segment.programDateTime?.getTime() === current.programDateTime.getTime())
        || (urlUtil.buildAbsoluteURL(mediaListUrl, segment.uri) === urlUtil.buildAbsoluteURL(this.mediaListUrl, current.uri)
          && segment.byterange?.offset === current.byterange?.offset && segment.byterange?.length === current.byterange?.length)) : -1
      this.segmentIndex = matched + 1
      this.lastSequence = matched < 0 ? -1n : BigInt(mediaPlayList.segments[matched].mediaSequenceExact)
    }

    this.mediaListUrl = mediaListUrl
    this.mediaPlayList = mediaPlayList
    this.minBuffer = this.mediaPlayList.duration || 0
    if (this.mediaPlayList.endlist) {
      this.options.isLive = false
    }
    this.loadedInit = null

    if (this.options.isLive && this.lastSequence < 0n && this.mediaPlayList.lowLatencyCompatibility) {
      const buffer = this.mediaPlayList.lowLatencyCompatibility.partHoldBack
        || this.mediaPlayList.lowLatencyCompatibility.holdBack
        || this.minBuffer

      let cache = 0
      let hasKeyframe = false
      let segIndex = 0
      for (let i = this.mediaPlayList.segments.length - 1; i >= 0; i--) {
        const segment = this.mediaPlayList.segments[i]
        if (segment.parts?.length) {
          if (!segment.uri) {
            continue
          }
          for (let j = segment.parts.length - 1; j >= 0; j--) {
            const part = segment.parts[j]
            if (!part.hint) {
              cache += part.duration
              if (part.independent) {
                hasKeyframe = true
              }
              if (cache >= buffer && hasKeyframe) {
                segIndex = i
                break
              }
            }
          }
          if (cache >= buffer && hasKeyframe) {
            break
          }
        }
        else {
          cache += segment.duration
          hasKeyframe = true
          if (cache >= buffer && hasKeyframe) {
            segIndex = i
            break
          }
        }
      }
      if (segIndex > 0) {
        this.lastSequence = BigInt(this.mediaPlayList.segments[segIndex - 1].mediaSequenceExact)
      }
      this.segmentIndex = segIndex
      this.minBuffer = cache
    }
  }

  public getMediaListUrl() {
    return this.mediaListUrl
  }

  private async checkNeedDecrypt(key: Segment['key'], uri: string, sequence: string) {

    if (!key) {
      this.aesDecryptPipe = null
      return
    }

    if (key.method.toLocaleLowerCase() !== 'aes-128'
      && key.method.toLocaleLowerCase() !== 'aes-128-ctr'
      && (key.method.toLocaleLowerCase() !== 'aes-256'
        && key.method.toLocaleLowerCase() !== 'aes-256-ctr'
        || !AESWebDecryptor.isSupport()
      )
    ) {
      if (uri.split('.').pop() === 'mp4') {
        this.aesDecryptPipe = null
        return
      }
      logger.fatal(`m3u8 ts not support EXT-X-KEY METHOD ${key.method}`)
    }

    const keyUrl = urlUtil.buildAbsoluteURL(this.mediaListUrl, key.uri)

    if (this.keyMap.has(keyUrl)) {
      this.currentKey = this.keyMap.get(keyUrl)
    }
    else {
      const controller = new AbortController()
      this.signal = controller
      try {
        const response = await fetch(keyUrl, { ...getFetchParams(this.info), signal: controller.signal })
        if (!response.ok) {
          await response.body?.cancel()
          throw new Error(`HLS key returned HTTP ${response.status}`)
        }
        this.currentKey = await response.arrayBuffer()
        this.keyMap.set(keyUrl, this.currentKey)
      }
      finally {
        if (this.signal === controller) {
          this.signal = null
        }
      }
    }

    this.currentIV = segmentIV(key.iv, sequence)
    this.aesDecryptPipe = new AESDecryptPipe(key.method.toLocaleLowerCase().indexOf('ctr') > 0 ? AesMode.CTR : AesMode.CBC)
    this.aesDecryptPipe.onFlush = async (buffer) => {
      return this.loader.read(buffer)
    }
    await this.aesDecryptPipe.expandKey(this.currentKey, this.currentIV)
  }

  private handleSlice(len: number, buffer: Uint8ArrayInterface) {
    const ext = this.loader.getUrl().split('.').pop()
    if (ext !== 'mp3') {
      // ID3
      if (!this.magicAdded && buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) {
        const format = Ext2Format[ext] ?? AVFormat.UNKNOWN
        if (format === AVFormat.UNKNOWN) {
          return len
        }
        if (len + 6 > buffer.length) {
          this.pendingBuffer = buffer.slice(len - 6)
        }
        buffer.set(buffer.slice(0, len - 6), 6)
        // 拥有 ID3 标签的 aac 等格式添加一个私有的头 LIMA 
        buffer[0] = 0x4c
        buffer[1] = 0x49
        buffer[2] = 0x4d
        buffer[3] = 0x41
        buffer[4] = (format >>> 8) & 0xff
        buffer[5] = format & 0xff
        this.magicAdded = true
        return this.pendingBuffer ? len : len + 6
      }
    }
    return len
  }

  public async read(buffer: Uint8ArrayInterface): Promise<number> {
    if (this.aborted) {
      return IOError.END
    }
    if (this.pendingBuffer) {
      let len = this.pendingBuffer.length
      buffer.set(this.pendingBuffer)
      this.pendingBuffer = null
      return len
    }

    let ret = 0

    if (this.loader) {
      ret = this.aesDecryptPipe ? (await this.aesDecryptPipe.read(buffer)) : (await this.loader.read(buffer))
      if (ret !== IOError.END || this.aborted) {
        return ret
      }
      else {
        if (!this.isInitLoader && !this.options.isLive) {
          this.segmentIndex++
        }
        this.loader = null
      }
    }

    if (this.options.isLive) {
      this.segmentIndex = this.mediaPlayList.segments.findIndex((segment) =>
        segment.uri && BigInt(segment.mediaSequenceExact) > this.lastSequence)
      if (this.segmentIndex < 0) {
        if (this.mediaPlayList.endlist) {
          return IOError.END
        }

        const wait = (this.mediaPlayList.targetDuration - (getTimestamp() - this.mediaPlayList.timestamp) / 1000) / 2
        if (wait > 0) {
          this.sleep = new Sleep(wait)
          await this.sleep
          this.sleep = null
          if (this.aborted) {
            return IOError.END
          }
        }
        if (typeof AbortController === 'function') {
          this.signal = new AbortController()
        }
        this.mediaPlayList = await fetchMediaPlayList(this.mediaListUrl, this.info, this.options, this.signal?.signal)
        this.signal = null
        if (this.aborted) {
          return IOError.END
        }
        return this.read(buffer)
      }

    }
    const segments = this.mediaPlayList.segments
    let segment = segments[this.segmentIndex]
    while (segment && !segment.uri) {
      segment = segments[++this.segmentIndex]
    }
    if (!segment) {
      return IOError.END
    }

    const init = initSectionId(segment)
    this.isInitLoader = init !== null && init !== this.loadedInit
    const resource = this.isInitLoader ? segment.map : segment
    const url = urlUtil.buildAbsoluteURL(this.mediaListUrl, resource.uri)
    const range = segmentRange(resource.byterange)
    if (this.isInitLoader && resource.key?.method.toLowerCase() === 'aes-128' && !resource.key.iv) {
      throw new Error('An encrypted HLS initialization section requires an explicit IV')
    }
    await this.checkNeedDecrypt(resource.key, resource.uri, segment.mediaSequenceExact)
    if (this.aborted) {
      return IOError.END
    }
    this.loader = new FetchIOLoader({ ...this.options, disableSegment: true })
    await this.loader.open({ ...this.info, url }, range)
    if (this.aborted) {
      return IOError.END
    }
    this.loadedInit = init
    if (!this.isInitLoader) {
      this.currentSegment = segment
      this.lastSequence = BigInt(segment.mediaSequenceExact)
    }
    ret = await (this.aesDecryptPipe ? this.aesDecryptPipe.read(buffer) : this.loader.read(buffer))
    return ret > 10 ? this.handleSlice(ret, buffer) : ret
  }

  public async seek(timestamp: int64, start: number = 0) {
    if (this.loader) {
      await this.loader.abort()
      this.loader = null
    }

    let duration = start
    let seekTime = Number(timestamp)
    let index = -1

    for (let i = 0; i < this.mediaPlayList.segments.length; i++) {
      if (is.number(this.mediaPlayList.segments[i].duration)) {
        duration += this.mediaPlayList.segments[i].duration
        if (duration * 1000 >= seekTime) {
          index = i
          break
        }
      }
    }
    if (index === -1) {
      index = this.mediaPlayList.segments.length - 1
    }
    this.segmentIndex = Math.max(0, index)
    this.currentSegment = null
    this.loadedInit = null
    this.pendingBuffer = null
    this.lastSequence = index > 0 ? BigInt(this.mediaPlayList.segments[index - 1].mediaSequenceExact) : -1n
    this.aborted = false
    return 0
  }

  public abortSleep() {
    this.aborted = true
    if (this.loader) {
      this.loader.abortSleep()
    }
    if (this.sleep) {
      this.sleep.stop()
      this.sleep = null
    }
  }

  public async abort() {
    this.abortSleep()
    if (this.signal) {
      this.signal.abort()
      this.signal = null
    }
    if (this.loader) {
      await this.loader.abort()
      this.loader = null
    }
  }

  public getMinBuffer() {
    return this.minBuffer
  }

  public getDuration() {
    return this.mediaPlayList.duration
  }

  public getNextFragmentStart(start: number = 0) {
    if (this.segmentIndex >= this.mediaPlayList.segments.length - 1) {
      return -1
    }
    for (let i = 0; i < this.segmentIndex + 1; i++) {
      if (is.number(this.mediaPlayList.segments[i].duration)) {
        start += this.mediaPlayList.segments[i].duration
      }
      else {
        return -1
      }
    }
    return start
  }
}

export default class HlsIOLoader extends IOLoader {

  private info: FetchInfo

  private masterPlaylist: MasterPlaylist

  private mediaPlayListIndex: number

  private mainLoader: MediaLoader
  private loaders: Map<AVMediaType, MediaLoader>

  private audioSelectedIndex: number
  private subtitleOriginIndex: number
  private subtitleSelectedIndex: number
  private subtitleChannels = new Map<string, { index: number, loader: MediaLoader }>()
  private openingSubtitles = new Map<string, AbortController>()

  private sleep: Sleep
  private aborted: boolean
  private start: number

  private async fetchMasterPlayList() {
    try {
      const res = await fetch(this.info.url, getFetchParams(this.info))
      if (!res.ok) {
        throw new Error(`Playlist returned HTTP ${res.status}`)
      }
      const text = await res.text()

      const playList: Playlist = hlsParser(text)

      if (playList.isMasterPlaylist) {
        this.masterPlaylist = playList as MasterPlaylist
        if (this.options.preferResolution || this.options.preferVideoCodec) {
          let width = 1
          let height = 1
          if (this.options.preferResolution) {
            const res = this.options.preferResolution.split('*')
            width = +res[0] || 1
            height = +res[1] || 1
          }
          let codecGot = false
          let resolutionDiff = Infinity
          let hasPreferCodec = this.masterPlaylist.variants.some((v) => {
            return v.codecs && v.codecs.indexOf(this.options.preferVideoCodec) >= 0
          })
          this.masterPlaylist.variants.forEach((v, i) => {
            if (this.options.preferVideoCodec
              && hasPreferCodec
              && v.codecs
              && v.codecs.indexOf(this.options.preferVideoCodec) === -1
            ) {
              return
            }
            if (!codecGot) {
              this.mediaPlayListIndex = i
              codecGot = true
            }
            if (v.resolution && this.options.preferResolution) {
              const vWidth = width === 1 ? 1 : v.resolution.width
              const vHeight = height === 1 ? 1 : v.resolution.height
              if (Math.abs(vWidth * vHeight - width * height) < resolutionDiff) {
                resolutionDiff = Math.abs(vWidth * vHeight - width * height)
                this.mediaPlayListIndex = i
              }
            }
          })
        }
        const variant = this.masterPlaylist.variants[this.mediaPlayListIndex]
        if (variant) {
          if (variant.audio.length && this.options.preferAudioLang) {
            let langPrefer = false
            variant.audio.forEach((v, i) => {
              if (v.language
                && v.language.indexOf(this.options.preferAudioLang) >= 0
                && !langPrefer
              ) {
                this.audioSelectedIndex = i
                if (v.language === this.options.preferAudioLang) {
                  langPrefer = true
                }
              }
            })
          }
          if (variant.subtitles.length && this.options.preferSubtitleLang) {
            let langPrefer = false
            variant.subtitles.forEach((v, i) => {
              if (v.language
                && v.language.indexOf(this.options.preferSubtitleLang) >= 0
                && !langPrefer
              ) {
                this.subtitleSelectedIndex = i
                if (v.language === this.options.preferSubtitleLang) {
                  langPrefer = true
                }
              }
            })
          }
        }
      }
      else {
        const mediaPlayList = playList as MediaPlaylist

        if (this.options.isLive && !mediaPlayList.endlist && mediaPlayList.segments.length < 2) {
          let wait = 5
          if (mediaPlayList.segments?.length) {
            wait = mediaPlayList.segments[0].duration * (2 - mediaPlayList.segments.length)
          }
          logger.warn(`wait for min buffer time, now segments: ${mediaPlayList.segments.length}`)
          await new Sleep(wait)
          return this.fetchMasterPlayList()
        }
        this.mainLoader = new MediaLoader(
          object.extend({ enableBandwidthReader: true }, this.options),
          this.info,
          this.info.url,
          mediaPlayList
        )
        this.loaders.set(AVMediaType.AVMEDIA_TYPE_VIDEO, this.mainLoader)
      }
      return playList
    }
    catch (error) {
      if (this.retryCount < this.options.retryCount) {
        this.retryCount++
        logger.error(`failed fetch m3u8 file, retry(${this.retryCount}/3)`)
        this.sleep = new Sleep(3)
        await this.sleep
        this.sleep = null
        if (this.aborted) {
          logger.fatal('HLSLoader: exception, fetch abort')
        }
        return this.fetchMasterPlayList()
      }
      else {
        this.status = IOLoaderStatus.ERROR
        logger.fatal('HLSLoader: exception, fetch slice error')
      }
    }
  }

  private buildUrl(url: string) {
    if (!/^https?/.test(url)) {
      url = urlUtil.buildAbsoluteURL(this.info.url, url)
    }
    return url
  }

  private async createLoader() {
    if (this.masterPlaylist) {
      const currentVariant = this.masterPlaylist.variants[this.mediaPlayListIndex]
      if (!currentVariant) {
        logger.fatal('no media playlist')
      }
      if (currentVariant.audio.length) {
        const mediaUrl = this.buildUrl(currentVariant.audio[this.audioSelectedIndex].uri)
        this.loaders.set(AVMediaType.AVMEDIA_TYPE_AUDIO, new MediaLoader(
          this.options,
          this.info,
          mediaUrl,
          await fetchMediaPlayList(
            mediaUrl,
            this.info,
            this.options
          )
        ))
      }
      // Optional renditions are opened by the subtitle consumer. A missing
      // default playlist must not prevent the media loader from opening.
      this.subtitleOriginIndex = this.mediaPlayListIndex

      const mediaUrl = this.buildUrl(currentVariant.uri)

      this.mainLoader = new MediaLoader(
        object.extend({ enableBandwidthReader: true }, this.options),
        this.info,
        mediaUrl,
        await fetchMediaPlayList(
          mediaUrl,
          this.info,
          this.options
        )
      )
      this.loaders.set(AVMediaType.AVMEDIA_TYPE_VIDEO, this.mainLoader)
    }
  }

  public async open(info: FetchInfo) {

    if (this.status === IOLoaderStatus.BUFFERING) {
      return 0
    }

    if (this.status !== IOLoaderStatus.IDLE) {
      return errorType.INVALID_OPERATE
    }

    this.info = info

    this.mediaPlayListIndex = 0
    this.audioSelectedIndex = 0
    this.subtitleSelectedIndex = 0
    this.loaders = new Map()

    this.status = IOLoaderStatus.CONNECTING
    this.retryCount = 0
    this.aborted = false
    this.start = 0

    await this.fetchMasterPlayList()

    if (!this.loaders.size && this.masterPlaylist) {
      await this.createLoader()
    }

    this.status = IOLoaderStatus.BUFFERING

    return 0
  }

  public async openSubtitleChannel(key: string, index: number, language?: string, title?: string) {
    const group = this.masterPlaylist?.variants[this.mediaPlayListIndex]?.subtitles
    if (!group || this.aborted || this.subtitleChannels.has(key) || this.openingSubtitles.has(key)) {
      return false
    }
    if (language || title) {
      const origin = this.masterPlaylist.variants[this.subtitleOriginIndex].subtitles
      if (origin[index]?.language !== language || origin[index]?.name !== title) {
        return false
      }
      index = subtitleRenditionIndex(origin, group, index)
    }
    if (!group[index]?.uri) {
      return false
    }
    const url = this.buildUrl(group[index].uri)
    const controller = new AbortController()
    this.openingSubtitles.set(key, controller)
    try {
      const list = await fetchMediaPlayList(url, this.info, this.options, controller.signal)
      if (!list?.segments?.length || controller.signal.aborted || this.aborted
        || this.masterPlaylist.variants[this.mediaPlayListIndex]?.subtitles !== group) {
        return false
      }
      this.subtitleChannels.set(key, { index, loader: new MediaLoader(this.options, this.info, url, list) })
      return true
    }
    finally {
      this.openingSubtitles.delete(key)
    }
  }

  public getSubtitleSegment(key: string) {
    return this.subtitleChannels.get(key)?.loader.getSubtitleSegment()
  }

  public async closeSubtitleChannel(key: string) {
    this.openingSubtitles.get(key)?.abort()
    const channel = this.subtitleChannels.get(key)
    this.subtitleChannels.delete(key)
    if (channel) {
      await channel.loader.abort()
    }
  }

  private async subtitleLoader(key = '') {
    if (!key && !this.subtitleChannels.has(key)) {
      await this.openSubtitleChannel(key, this.subtitleSelectedIndex)
    }
    return this.subtitleChannels.get(key)?.loader
  }

  public async read(buffer: Uint8ArrayInterface, options: {
    mediaType: AVMediaType
    subtitleChannel?: string
  }): Promise<number> {
    if (!options) {
      return errorType.INVALID_ARGUMENT
    }
    if (options.mediaType === AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
      const loader = await this.subtitleLoader(options.subtitleChannel)
      return loader ? loader.read(buffer) : IOError.END
    }
    const ret = await this.loaders.get(options.mediaType).read(buffer)
    if (ret < 0 && ret !== IOError.AGAIN) {
      this.status = ret === IOError.END ? IOLoaderStatus.COMPLETE : IOLoaderStatus.ERROR
    }
    return ret
  }

  public async seek(timestamp: int64, options: {
    mediaType: AVMediaType
    subtitleChannel?: string
  }) {

    if (!options) {
      return errorType.INVALID_ARGUMENT
    }

    if (options.mediaType === AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
      const loader = await this.subtitleLoader(options.subtitleChannel)
      return loader ? loader.seek(timestamp, this.start) : errorType.INVALID_ARGUMENT
    }
    await this.loaders.get(options.mediaType).seek(timestamp, this.start)

    if (this.status === IOLoaderStatus.COMPLETE) {
      this.status = IOLoaderStatus.BUFFERING
    }
    return 0
  }

  public async size() {
    return 0n
  }

  public async abort() {
    this.aborted = true
    this.openingSubtitles.forEach((controller) => controller.abort())
    await Promise.all([...this.subtitleChannels.keys()].map((key) => this.closeSubtitleChannel(key)))
    for (let loader of this.loaders) {
      await loader[1].abort()
    }
    if (this.sleep) {
      this.sleep.stop()
      this.sleep = null
    }
  }

  public async stop() {
    await this.abort()
    this.status = IOLoaderStatus.IDLE
  }

  public getDuration() {
    return this.mainLoader?.getDuration() ?? 0
  }

  public hasVideo() {
    if (this.masterPlaylist) {
      return this.masterPlaylist.variants.length > 0
    }
    return !!this.mainLoader
  }

  public hasAudio() {
    if (this.masterPlaylist) {
      const currentVariant = this.masterPlaylist.variants[this.mediaPlayListIndex]
      return currentVariant.audio.length > 0
    }
  }

  public hasSubtitle() {
    if (this.masterPlaylist) {
      const currentVariant = this.masterPlaylist.variants[this.mediaPlayListIndex]
      return currentVariant.subtitles.length > 0
    }
  }

  public getVideoList(): IOLoaderVideoStreamInfo {
    return {
      list: this.masterPlaylist?.variants.map((variant) => {
        return {
          width: variant.resolution?.width ?? 0,
          height: variant.resolution?.height ?? 0,
          frameRate: variant.frameRate ?? 0,
          codec: variant.codecs,
          bandwidth: variant.bandwidth
        }
      }) ?? [],
      selectedIndex: this.mediaPlayListIndex || 0
    }
  }

  public getAudioList(): IOLoaderAudioStreamInfo {
    if (this.masterPlaylist && this.hasAudio()) {
      const currentVariant = this.masterPlaylist.variants[this.mediaPlayListIndex]
      return {
        list: currentVariant.audio.map((item) => {
          return {
            lang: item.language,
            codec: item.name
          }
        }),
        selectedIndex: this.audioSelectedIndex
      }
    }
    return {
      list: [],
      selectedIndex: 0
    }
  }

  public getSubtitleList(): IOLoaderSubtitleStreamInfo {
    if (this.masterPlaylist) {
      const currentVariant = this.masterPlaylist.variants[this.mediaPlayListIndex]
      const captions = currentVariant.closedCaptions.filter((entry) => /^(?:CC[1-4]|SERVICE(?:[1-9]|[1-5][0-9]|6[0-3]))$/.test(entry.instreamId))
        .map((entry) => ({ id: entry.instreamId, language: entry.language, title: entry.name }))
      return {
        ...(captions.length ? { captions } : {}),
        list: currentVariant.subtitles.map((item) => {
          return {
            lang: item.language,
            codec: item.name
          }
        }),
        selectedIndex: this.subtitleSelectedIndex
      }
    }
    return {
      list: [],
      selectedIndex: 0
    }
  }

  public async selectVideo(index: number) {
    if (this.masterPlaylist) {
      const currentVariant = this.masterPlaylist.variants[index]
      if (currentVariant) {
        const mediaUrl = this.buildUrl(currentVariant.uri)
        const list = await fetchMediaPlayList(
          mediaUrl,
          this.info,
          this.options
        )
        if (!list?.segments?.length) {
          throw new Error('Empty HLS video playlist')
        }
        // Resolve every dependent playlist before committing any change. An
        // audio or subtitle group can be reordered between video variants.
        const previous = this.masterPlaylist.variants[this.mediaPlayListIndex]
        const updates: Array<() => void> = []
        const dependencies = [
          { audio: true, loader: this.loaders.get(AVMediaType.AVMEDIA_TYPE_AUDIO), index: this.audioSelectedIndex,
            commit: (next: number) => {
              this.audioSelectedIndex = next
            } },
          ...[...this.subtitleChannels.entries()].map(([key, channel]) => ({
            audio: false, loader: channel.loader, index: channel.index, commit: (next: number) => {
              channel.index = next
              if (!key) {
                this.subtitleSelectedIndex = next
              }
            }
          }))
        ]
        for (const dependency of dependencies) {
          const { loader, audio } = dependency
          if (!loader) {
            continue
          }
          const kind = audio ? 'audio' : 'subtitles'
          const old = previous[kind][dependency.index]
          const group = currentVariant[kind]
          let next = subtitleRenditionIndex(previous[kind], group, dependency.index)
          if (next === -1 && old?.language && audio) {
            next = group.findIndex((item) => item.language === old.language)
          }
          if (next === -1 || !group[next].uri) {
            throw new Error('Missing selected HLS track in new rendition')
          }
          const url = this.buildUrl(group[next].uri)
          if (url !== loader.getMediaListUrl()) {
            const replacement = await fetchMediaPlayList(url, this.info, this.options)
            if (!replacement?.segments?.length) {
              throw new Error('Empty HLS track playlist')
            }
            updates.push(() => loader.setMediaPlayList(url, replacement))
          }
          updates.push(() => dependency.commit(next))
        }
        for (const update of updates) {
          update()
        }
        this.loaders.get(AVMediaType.AVMEDIA_TYPE_VIDEO).setMediaPlayList(mediaUrl, list)
        this.mediaPlayListIndex = index
        return this.loaders.get(AVMediaType.AVMEDIA_TYPE_VIDEO).getNextFragmentStart(this.start)
      }
    }
    return -1
  }

  public async selectAudio(index: number) {
    if (this.masterPlaylist) {
      const currentVariant = this.masterPlaylist.variants[this.mediaPlayListIndex]
      if (currentVariant?.audio[index]) {
        const mediaUrl = this.buildUrl(currentVariant.audio[index].uri)
        const list = await fetchMediaPlayList(
          mediaUrl,
          this.info,
          this.options
        )
        this.loaders.get(AVMediaType.AVMEDIA_TYPE_AUDIO).setMediaPlayList(mediaUrl, list)
        this.audioSelectedIndex = index
        return this.loaders.get(AVMediaType.AVMEDIA_TYPE_AUDIO).getNextFragmentStart(this.start)
      }
    }
    return -1
  }

  public async selectSubtitle(index: number) {
    const group = this.masterPlaylist?.variants[this.mediaPlayListIndex]?.subtitles
    if (!group?.[index]?.uri) {
      return -1
    }
    const channel = this.subtitleChannels.get('')
    if (!channel) {
      if (!await this.openSubtitleChannel('', index)) {
        return -1
      }
    }
    else if (channel.index !== index) {
      const mediaUrl = this.buildUrl(group[index].uri)
      const list = await fetchMediaPlayList(mediaUrl, this.info, this.options)
      if (!list?.segments?.length || this.aborted || this.subtitleChannels.get('') !== channel) {
        return -1
      }
      channel.loader.setMediaPlayList(mediaUrl, list)
      channel.index = index
    }
    this.subtitleSelectedIndex = index
    return this.subtitleChannels.get('').loader.getNextFragmentStart(this.start)
  }

  public getMinBuffer() {
    return this.mainLoader?.getMinBuffer() ?? 0
  }

  public setStart(start: number) {
    this.start = start
  }
}
