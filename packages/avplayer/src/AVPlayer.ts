/*
 * libmedia AVPlayer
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
  IOPipeline,
  DemuxPipeline,
  AudioDecodePipeline,
  VideoDecodePipeline,
  AudioRenderPipeline,
  VideoRenderPipeline,
  playbackPaths,
  Stats
} from '@libmedia/avpipeline'

import {
  is,
  text,
  logger,
  bigint,
  array,
  object,
  browser,
  os,
  Emitter,
  type EmitterOptions,
  generateUUID,
  url as urlUtils,
  support,
  restrain,
  type Data,
  type Fn,
  type PromisePending
} from '@libmedia/common'

import {
  Timer,
  Sleep
} from '@libmedia/common/timer'

import {
  IPCPort,
  REQUEST,
  type RpcMessage
} from '@libmedia/common/network'

import {
  mutex,
  type Thread,
  closeThread,
  createThreadFromClass,
  type WebAssemblyResource,
  compileResource as compile,
  config as cheapConfig,
  Memory,
  memset,
  mapUint8Array,
  mapSafeUint8Array,
  memcpyFromUint8Array
} from '@libmedia/cheap'

import {
  unrefAVPacket,
  unrefAVFrame,
  compileResource,
  errorType,
  AVCodecID,
  AVMediaType,
  AVPacketSideDataType,
  addSideData,
  getSideData,
  AVSeekFlags,
  IOType,
  IOFlags,
  AVFormat,
  AVSampleFormat,
  avQ2D,
  avRescaleQ,
  NOPTS_VALUE_BIGINT,
  getVideoCodec,
  requiresWasmVideoDecoder,
  getAudioCodec,
  type AVStreamInterface,
  type AVStreamMetadataEncryption,
  AVDisposition,
  AVStreamMetadataKey,
  isHdr,
  hasAlphaChannel,
  serializeAVCodecParameters,
  analyzeUrlIOLoader,
  getWasmUrl,
  encryptionInitInfo2SideData,
  encryptionSideData2InitInfo,
  type EncryptionInitInfo,
  avMalloc,
  AVCodecParameterFlags,
  getVideoMimeType,
  getAudioMimeType,
  isDolbyVision
} from '@libmedia/avutil'

import {
  AV_MILLI_TIME_BASE_Q,
  channel,
  configureAudioDestination,
  getHardwarePreference,
  mediaType2AVMediaType,
  Ext2Format
} from '@libmedia/avutil/internal'

import {
  AudioSourceWorkletNode,
  RenderMode,
  AudioSourceBufferNode
} from '@libmedia/avrender'

import {
  type AVFormatContextInterface,
  dump,
  dumpUtils
} from '@libmedia/avformat'

import { digital2Tag } from '@libmedia/avformat/internal'

import {
  FetchIOLoader,
  FileIOLoader,
  CustomIOLoader,
  type WebSocketOptions,
  WebSocketIOLoader,
  SocketIOLoader,
  WebTransportIOLoader,
  type IOLoaderOptions
} from '@libmedia/avnetwork'

import registerProcessor from '@libmedia/avrender/registerProcessor'

import type { ControllerObserver } from './Controller'
import Controller from './Controller'
import * as eventType from './eventType'
import supportOffscreenCanvas from './function/supportOffscreenCanvas'
import createMessageChannel from './function/createMessageChannel'
import type MSEPipeline from './mse/MSEPipeline'
import StatsController from './StatsController'
import getMediaSource from './function/getMediaSource'
import getMseVideoType from './function/getMseVideoType'
import { selectInitialAudioTrack } from './function/selectInitialAudioTrack'
import { selectHybridAudio } from './function/selectHybridAudio'
import RenderedAudioClock from './function/RenderedAudioClock'
import attachMediaSource from './function/attachMediaSource'
import { WebAudioDecoder, WebVideoDecoder } from '@libmedia/avcodec'
import { readWasmResponse, resolveDecoderResource } from './function/resolveDecoderResource'
import JitterBufferController from './JitterBufferController'
import ClosedCaptionStore, { type CaptionHistory, type CaptionFrame } from './subtitle/ClosedCaptionStore'
import type SubtitleRender from './subtitle/SubtitleRender'
import type { TextSubtitleCue } from './subtitle/TextSubtitleBuffer'
import type { playerEventChanged, playerEventChanging, playerEventError, playerEventNoParam,
  playerEventProgress, playerEventSubtitleDelayChange, playerEventTime, playerEventVolumeChange
} from './type'
import type { AVPlayerGlobalData } from './struct'
import IODemuxPipelineProxy from './worker/IODemuxPipelineProxy'
import AudioPipelineProxy from './worker/AudioPipelineProxy'
import VideoPipelineProxy from './worker/VideoPipelineProxy'
import MSEPipelineProxy from './worker/MSEPipelineProxy'
import getKeySystemFromSystemId from './drm/getKeySystemFromSystemId'
import { DRMType } from './drm/drm'
import kid2Base64 from './drm/kid2Base64'

export const Events = eventType

const ObjectFitMap = {
  [RenderMode.FILL]: 'cover',
  [RenderMode.FIT]: 'contain'
}

export type SubtitleSlot = 0 | 1
interface SubtitleSource {
  kind: 'external' | 'embedded' | 'rendition' | 'caption'
  caption?: CaptionHistory
  id: number
  index: number
  taskId?: string
  stream?: AVStreamInterface
  language?: string
  title?: string
  running?: boolean
}

interface SubtitleState {
  caption?: ReturnType<CaptionHistory['cursor']>
  source?: SubtitleSource
  render?: SubtitleRender
  delay: number
}

const emptyTextSubtitles: readonly TextSubtitleCue[] = []

export interface ExternalSubtitle {
  /**
   * 字幕源，支持 url 和 文件
   */
  source: string | File
  /**
   * 字幕语言
   */
  lang?: string
  /**
   * 字幕标题
   */
  title?: string
}

interface ExternalSubtitleTask extends ExternalSubtitle {
  taskId: string
  streamId: int32
  ioloader2DemuxerChannel: MessageChannel
}

export interface DRMSystemOptions {
  /**
   * 音频 drm 级别
   */
  audioRobustness?: string
  /**
   * 视频 drm 级别
   */
  videoRobustness?: string
  /**
   * license 请求 url
   */
  requestUrl?: string
  /**
   * license 请求需要附加的 header
   */
  header?: Data
  /**
   * license 请求方法
   */
  method?: string
  /**
   * 设置 license server 公钥
   */
  certificate?: BufferSource
  /**
   * 自定义 license 请求
   * 
   * @param drmSystemKey drm 系统
   * @param messageType 请求类型
   * @param message 请求 body
   * @param url 附加的 license url（比如 dash 清单里面带有的 url）ClearKey 有这种场景
   * @returns 
   */
  onRequest?: (
    drmSystemKey: DRMType,
    messageType: MediaKeyMessageType,
    message: ArrayBuffer,
    url?: string
  ) => Promise<BufferSource>
}

export interface AVPlayerOptions {
  /** True hands PGS and VobSub to the host via readBitmapSubtitles. False
   * excludes both. With no override PGS uses the built-in decoder. */
  delegateBitmapSubtitles?: boolean
  /** Pass complete TTML documents and tx3g samples to a renderer that
   * understands authored regions, style runs, fonts and timed effects. */
  delegateDocumentSubtitles?: boolean
  /** The host accepts DVB subtitle PES payloads or raw DVB segments. */
  delegateDvbSubtitles?: boolean
  /** Receives B24 data groups, with a language tag and profile prepended to the initial management header. */
  delegateAribSubtitles?: boolean
  /** The host accepts a selected DVB Teletext page and its complete magazine data. */
  delegateTeletextSubtitles?: boolean
  /** Extract line-21 pairs and DTVCC service commands from the existing video cursor. */
  delegateClosedCaptions?: boolean
  /** The host accepts AVI DXSA/DXSB subtitles via readBitmapSubtitles. */
  delegateXsubSubtitles?: boolean
  /**
   * dom 挂载元素
   * 
   * 也可以传一个 MediaStream 容器，AVPlayer 会将音视频写入 MediaStreamTrack 放入 MediaStream 可用于 webrtc 等应用
   */
  container: HTMLDivElement | MediaStream
  /**
   * 自定义 wasm 请求 base url
   * 
   *  `${wasmBaseUrl}/decode/aac.wasm`
   */
  wasmBaseUrl?: string
  /**
   * 获取 wasm 回调
   * 
   * @param type 
   * @param codecId 
   * @param mediaType 
   * @returns 
   */
  getWasm?: (type: 'decoder' | 'resampler' | 'stretchpitcher', codecId?: AVCodecID, mediaType?: AVMediaType) => string | ArrayBuffer | WebAssemblyResource
  /**
   * 是否是直播（已弃用，请在 load 方法中传递参数）
   * @deprecated
   */
  isLive?: boolean
  /**
   * 自定义检查是否使用 mse 模式
   */
  checkUseMSE?: (streams: AVStreamInterface[]) => boolean
  /**
   * 是否启用硬件加速
   */
  enableHardware?: boolean
  /**
   * 是否启用 WebGPU 渲染
   */
  enableWebGPU?: boolean
  /**
   * 是否启用 WebCodecs 编解码
   */
  enableWebCodecs?: boolean
  /**
   * 是否启用 worker，非多线程环境下使用
   * 
   * 启用之后在非多线程下，io 和 demux 一个 worker；音频解码渲染一个 worker；视频解码渲染一个 worker
   */
  enableWorker?: boolean
  /**
   * 是否启用 AudioWorklet
   */
  enableAudioWorklet?: boolean
  /**
   * 是否循环播放
   */
  loop?: boolean
  /**
   * 是否开启 jitter buffer
   */
  enableJitterBuffer?: boolean
  /**
   * 是否开启低延时模式（直播）开启之后会根据网络情况自动调整 buffer，尽量在不卡顿的情况下降低延时
   */
  lowLatency?: boolean
  /**
   * jitter buffer 最大值 lowLatency 模式下影响最高延时（秒）
   */
  jitterBufferMax?: float
  /**
   * jitter buffer 最小值 lowLatency 模式下影响最低延时（秒）
   */
  jitterBufferMin?: float
  /**
   * 预加载 buffer 时长，点播使用（秒）
   */
  preLoadTime?: float
  /**
   * 自定义查找播放流回调，返回 undefined 时使用该媒体类型的默认选流逻辑
   */
  findBestStream?: (streams: AVStreamInterface[], mediaType: AVMediaType) => AVStreamInterface | undefined
  /**
   * 配置 audioWorklet 的缓冲区大小，以 128 采样为单位
   * 某些机器上 audioWorklet 线程与其他线程通信延迟较大会导致音频播放卡顿，此时可以调大这个
   * 
   * Defaults to 48 quanta for a clocked soundtrack, otherwise 10 on desktop and 20 on mobile.
   */
  audioWorkletBufferLength?: int32
  /** Track normal-speed PCM timestamps at the AudioWorklet output for synchronizing an external video. */
  enableAudioOutputClock?: boolean
  /**
   * 音频下混到更少声道（如 5.1 到立体声）时中置声道的电平，影片的对白通常在中置声道
   *
   * 0.707 为 -3dB（默认，与 FFmpeg 相同），1 为 0dB，1.414 为 +3dB；MSE 模式下不生效
   *
   * Level of the center channel when the sound is downmixed to fewer channels (5.1 to stereo for example), where the dialogue of a film usually is
   *
   * 0.707 is -3dB (default, the same as FFmpeg), 1 is 0dB, 1.414 is +3dB; no effect in MSE mode
   */
  centerMixLevel?: double
  /**
   * DRM 配置
   */
  drmSystemOptions?: DRMSystemOptions
}

export interface AVPlayerLoadOptions {
  /** Receiver-playable HLS alternative for this particular input. */
  nativeHlsUrl?: string
  /**
   * 源扩展名
   * 强制指定扩展名，对没有扩展名的 url 链接使用
   */
  ext?: string
  /**
   * 需要一起加载的外挂字幕
   */
  externalSubtitles?: ExternalSubtitle[]
  /**
   * http 请求配置
   */
  http?: {
    /**
     * http 请求需要添加的 header
     */
    headers?: Data
    /**
     * http 请求的 credentials 配置
     */
    credentials?: RequestCredentials
    /**
     * http 请求的 referrerPolicy 配置
     */
    referrerPolicy?: ReferrerPolicy
  }
  /**
   * websocket 配置
   */
  websocket?: WebSocketOptions
  /**
   * webtransport 配置
   */
  webtransport?: WebTransportOptions
  /**
   * 如果 source 是被 Websocket 或者 WebTransport 代理的，这里传源地址
   * 像 rtmp 需要使用到这个源地址
   */
  uri?: string
  /**
   * 透传给 format 的参数
   */
  formatOptions?: Data
  /**
   * 设置源是否是直播，覆盖 AVPlayerOptions 里面的配置
   */
  isLive?: boolean
  /**
   * ioLoader 配置参数
   */
  ioLoaderOptions?: Omit<IOLoaderOptions, 'isLive'>
  /**
   * 最大分析时长（秒）用于分析流参数的最大时长，默认 3 秒
   */
  maxProbeDuration?: number
}

export interface AVPlayerPlayOptions {
  /** Prefer the native media source after codec and container checks pass. */
  preferMSE?: boolean
  /** Initial audio stream ID returned by getStreams(). */
  audioStreamId?: number
  /**
   * 是否播放音频
   */
  audio?: boolean
  /**
   * 是否播放视频
   */
  video?: boolean
  /**
   * 是否播放字幕
   */
  subtitle?: boolean
  /** Optional initial pair, using ids from getSubtitleStreams(). */
  subtitleStreamId?: number
  secondarySubtitleStreamId?: number
  /**
   * 强制使用音频作为主时间同步
   */
  audioMasterForce?: boolean
}

export const AVPlayerSupportedCodecs = [
  AVCodecID.AV_CODEC_ID_DVVIDEO,
  AVCodecID.AV_CODEC_ID_DVAUDIO,
  AVCodecID.AV_CODEC_ID_TRUEHD,
  AVCodecID.AV_CODEC_ID_MLP,
  AVCodecID.AV_CODEC_ID_ALAC,
  AVCodecID.AV_CODEC_ID_H264,
  AVCodecID.AV_CODEC_ID_HEVC,
  AVCodecID.AV_CODEC_ID_MPEG4,
  AVCodecID.AV_CODEC_ID_VVC,
  AVCodecID.AV_CODEC_ID_AV1,
  AVCodecID.AV_CODEC_ID_VP8,
  AVCodecID.AV_CODEC_ID_VP9,
  AVCodecID.AV_CODEC_ID_THEORA,
  AVCodecID.AV_CODEC_ID_MPEG2VIDEO,
  AVCodecID.AV_CODEC_ID_MPEG1VIDEO,
  AVCodecID.AV_CODEC_ID_H261,
  AVCodecID.AV_CODEC_ID_H263,
  AVCodecID.AV_CODEC_ID_H263I,
  AVCodecID.AV_CODEC_ID_H263P,
  AVCodecID.AV_CODEC_ID_MSMPEG4V1,
  AVCodecID.AV_CODEC_ID_MSMPEG4V2,
  AVCodecID.AV_CODEC_ID_MSMPEG4V3,
  AVCodecID.AV_CODEC_ID_RV10,
  AVCodecID.AV_CODEC_ID_RV20,
  AVCodecID.AV_CODEC_ID_RV30,
  AVCodecID.AV_CODEC_ID_RV40,
  AVCodecID.AV_CODEC_ID_WMV1,
  AVCodecID.AV_CODEC_ID_WMV2,
  AVCodecID.AV_CODEC_ID_WMV3,
  AVCodecID.AV_CODEC_ID_VC1,
  AVCodecID.AV_CODEC_ID_MJPEG,
  AVCodecID.AV_CODEC_ID_PNG,
  AVCodecID.AV_CODEC_ID_WEBP,
  AVCodecID.AV_CODEC_ID_GIF,
  AVCodecID.AV_CODEC_ID_TIFF,
  AVCodecID.AV_CODEC_ID_BMP,

  AVCodecID.AV_CODEC_ID_AAC,
  AVCodecID.AV_CODEC_ID_MP3,
  AVCodecID.AV_CODEC_ID_MP2,
  AVCodecID.AV_CODEC_ID_OPUS,
  AVCodecID.AV_CODEC_ID_FLAC,
  AVCodecID.AV_CODEC_ID_SPEEX,
  AVCodecID.AV_CODEC_ID_VORBIS,
  AVCodecID.AV_CODEC_ID_AC3,
  AVCodecID.AV_CODEC_ID_EAC3,
  AVCodecID.AV_CODEC_ID_DTS,
  AVCodecID.AV_CODEC_ID_WMAV1,
  AVCodecID.AV_CODEC_ID_WMAV2,
  AVCodecID.AV_CODEC_ID_WMAVOICE,
  AVCodecID.AV_CODEC_ID_WMALOSSLESS,
  AVCodecID.AV_CODEC_ID_WMAPRO,
  AVCodecID.AV_CODEC_ID_COOK,
  AVCodecID.AV_CODEC_ID_SIPR,
  AVCodecID.AV_CODEC_ID_RALF,

  AVCodecID.AV_CODEC_ID_WEBVTT,
  AVCodecID.AV_CODEC_ID_SUBRIP,
  AVCodecID.AV_CODEC_ID_ASS,
  AVCodecID.AV_CODEC_ID_SSA,
  AVCodecID.AV_CODEC_ID_TTML,
  AVCodecID.AV_CODEC_ID_MOV_TEXT,
  AVCodecID.AV_CODEC_ID_TEXT,
  AVCodecID.AV_CODEC_ID_HDMV_PGS_SUBTITLE
]

export const AVPlayerMSESupportedCodecs = [
  AVCodecID.AV_CODEC_ID_H264,
  AVCodecID.AV_CODEC_ID_HEVC,
  AVCodecID.AV_CODEC_ID_AV1,
  AVCodecID.AV_CODEC_ID_VP8,
  AVCodecID.AV_CODEC_ID_VP9,

  AVCodecID.AV_CODEC_ID_AAC,
  AVCodecID.AV_CODEC_ID_MP3,
  AVCodecID.AV_CODEC_ID_OPUS,
  AVCodecID.AV_CODEC_ID_FLAC,
  AVCodecID.AV_CODEC_ID_VORBIS
]

const defaultAVPlayerOptions: Partial<AVPlayerOptions> = {
  enableHardware: true,
  enableWebGPU: true,
  enableWorker: true,
  enableWebCodecs: true,
  enableAudioWorklet: true,
  loop: false,
  enableJitterBuffer: true,
  jitterBufferMax: 4,
  jitterBufferMin: 1,
  lowLatency: false,
  preLoadTime: 4
}

export const enum AVPlayerStatus {
  STOPPED,
  DESTROYING,
  DESTROYED,
  LOADING,
  LOADED,
  PLAYING,
  PLAYED,
  ENDED,
  PAUSED,
  SEEKING,
  CHANGING
}

export const enum AVPlayerProgress {
  OPEN_FILE,
  ANALYZE_FILE,
  LOAD_AUDIO_DECODER,
  LOAD_VIDEO_DECODER
}

export default class AVPlayer extends Emitter implements ControllerObserver {
  /**
   * @hidden
   */
  static Instances: AVPlayer[] = []

  /**
   * @hidden
   */
  static canUseHDRRender: boolean = false
  /**
   * @hidden
   */
  static hdrRenderDetect: boolean = false
  /**
   * @hidden
   */
  static outputHDRCanvasColorSpace: 'srgb' | 'display-p3' = 'srgb'
  /**
   * @hidden
   */
  static hdrMedia: MediaQueryList

  static Util = {
    compile,
    browser,
    os
  }

  static Events = eventType

  static IOLoader = {
    CustomIOLoader,
    FetchIOLoader,
    FileIOLoader,
    WebSocketIOLoader,
    SocketIOLoader,
    WebTransportIOLoader
  }

  static level: number = logger.INFO
  /**
   * @hidden
   */
  static DemuxThreadReady: Promise<void>
  /**
   * @hidden
   */
  static AudioThreadReady: Promise<void>
  /**
   * @hidden
   */
  static VideoThreadReady: Promise<void>
  /**
   * @hidden
   */
  static MSEThreadReady: Promise<void>
  /**
   * @hidden
   */
  static IODemuxProxy: IODemuxPipelineProxy
  /**
   * @hidden
   */
  static AudioPipelineProxy: AudioPipelineProxy
  /**
   * @hidden
   */
  static MSEPipelineProxy: MSEPipelineProxy

  /**
   * @hidden
   * 下面的线程所有 AVPlayer 实例共享
   */
  static IOThread: Thread<IOPipeline>
  /**
   * @hidden
   */
  static DemuxerThread: Thread<DemuxPipeline>
  /**
   * @hidden
   */
  static AudioDecoderThread: Thread<AudioDecodePipeline>
  /**
   * @hidden
   */
  static AudioRenderThread: Thread<AudioRenderPipeline>
  /**
   * @hidden
   */
  static VideoRenderThread: Thread<VideoRenderPipeline>
  /**
   * @hidden
   */
  static MSEThread: Thread<MSEPipeline>

  static audioContext: AudioContext
  /**
   * @hidden
   */
  static Resource: Map<string, WebAssemblyResource | ArrayBuffer> = new Map()

  // 解码线程每个 player 独占一个
  // TODO 若需要同时播放大量视频，可以考虑实现一个 VideoDecoderThreadPool
  // 来根据各个视频规格做线程解码任务调度，降低系统线程切换开销，这里就不实现了
  private VideoDecoderThread: Thread<VideoDecodePipeline>
  private VideoRenderThread: Thread<VideoRenderPipeline>
  private VideoPipelineProxy: VideoPipelineProxy

  // AVPlayer 各个线程间共享的数据
  private GlobalData: AVPlayerGlobalData

  public taskId: string
  public subTaskId: string
  public subtitleTaskId: string
  private ext: string
  private source: string | File | CustomIOLoader
  private nativeHlsUrl: string
  private detachMediaSource: () => void
  private ioIPCPort: IPCPort
  private options: AVPlayerOptions

  private ioloader2DemuxerChannel: MessageChannel
  private demuxer2VideoDecoderChannel: MessageChannel
  private demuxer2AudioDecoderChannel: MessageChannel
  private videoDecoder2VideoRenderChannel: MessageChannel
  private audioDecoder2AudioRenderChannel: MessageChannel
  private audioRender2AudioWorkletChannel: MessageChannel

  private audioSourceNode: AudioSourceWorkletNode | AudioSourceBufferNode
  private outputClock: RenderedAudioClock
  private gainNode: GainNode

  private formatContext: AVFormatContextInterface
  private canvas: HTMLCanvasElement
  private updateCanvas: HTMLCanvasElement
  private video: HTMLVideoElement
  private audio: HTMLAudioElement
  private controller: Controller

  private volume: double
  private playRate: double
  private renderMode: RenderMode
  private renderRotate: double
  private flipHorizontal: boolean
  private flipVertical: boolean

  private useMSE: boolean
  private audioEnded: boolean
  private videoEnded: boolean
  private status: AVPlayerStatus
  private lastStatus: AVPlayerStatus
  private playChannels: number
  private centerMixLevel: double
  private seekedTimestamp: int64
  private isLive_: boolean
  private drmSystemKey: DRMType
  private drmSession: MediaKeySession
  private stopPending: Promise<void>

  private statsController: StatsController
  private jitterBufferController: JitterBufferController

  private selectedVideoStream: AVStreamInterface
  private selectedAudioStream: AVStreamInterface
  private subtitleSlots: SubtitleState[] = [{ delay: 0 }, { delay: 0 }]
  private closedCaptions?: ClosedCaptionStore
  private subtitleSources: SubtitleSource[] = []
  private subtitleFlags: int32 = 0
  private externalSubtitleTasks: ExternalSubtitleTask[]
  private subtitleUpdate: Promise<void> = Promise.resolve()
  private subtitleGeneration = 0
  private subtitleRequests = [new Set<AbortController>(), new Set<AbortController>()]

  private changingStreamPending: {
    pending: PromisePending
    mediaType: AVMediaType
    start: number
  }[]
  private handleChangingStreamPendingTimer: Timer

  constructor(options: AVPlayerOptions) {
    super(true)
    this.options = object.extend({}, defaultAVPlayerOptions, options)
    this.taskId = generateUUID()
    this.status = AVPlayerStatus.STOPPED

    this.volume = 1
    this.playRate = 1
    this.centerMixLevel = this.options.centerMixLevel
    this.renderMode = RenderMode.FIT
    this.renderRotate = 0
    this.flipHorizontal = false
    this.flipVertical = false
    this.seekedTimestamp = NOPTS_VALUE_BIGINT
    this.isLive_ = !!options.isLive

    this.GlobalData = make<AVPlayerGlobalData>()

    this.statsController = new StatsController(
      addressof(this.GlobalData.stats),
      !(cheapConfig.USE_THREADS || !support.worker || !this.options.enableWorker),
      this
    )
    this.externalSubtitleTasks = []
    this.changingStreamPending = []
    this.handleChangingStreamPendingTimer = new Timer(() => {
      this.handleChangingStreamPending()
    }, 200, 200)

    mutex.init(addressof(this.GlobalData.avpacketListMutex))
    mutex.init(addressof(this.GlobalData.avframeListMutex))

    AVPlayer.Instances.push(this)

    logger.info(`create player, taskId: ${this.taskId}`)
  }

  /**
   * 当前播放时间戳（毫秒）
   */
  get currentTime(): int64 {
    if (this.useMSE) {
      return static_cast<int64>((((this.video || this.audio)?.currentTime || 0) * 1000) as double)
    }
    if (this.selectedAudioStream && this.selectedVideoStream) {
      return bigint.max(this.GlobalData.stats.audioCurrentTime, this.GlobalData.stats.videoCurrentTime)
    }
    else if (this.selectedAudioStream) {
      return this.GlobalData.stats.audioCurrentTime
    }
    else if (this.selectedVideoStream) {
      return this.GlobalData.stats.videoCurrentTime
    }
    return 0n
  }

  /**
   * @hidden
   */
  private isBitmapSubtitle(codec: AVCodecID) {
    return codec === AVCodecID.AV_CODEC_ID_HDMV_PGS_SUBTITLE || codec === AVCodecID.AV_CODEC_ID_DVD_SUBTITLE
      || codec === AVCodecID.AV_CODEC_ID_DVB_SUBTITLE || codec === AVCodecID.AV_CODEC_ID_XSUB
      || codec === AVCodecID.AV_CODEC_ID_DVB_TELETEXT
      || codec === AVCodecID.AV_CODEC_ID_ARIB_CAPTION
  }

  private isCodecIdSupported(codecId: AVCodecID, codecType: AVMediaType, isMSE: boolean = false) {
    if (codecId === AVCodecID.AV_CODEC_ID_DVB_SUBTITLE) {
      return !!this.options.delegateDvbSubtitles
    }
    if (codecId === AVCodecID.AV_CODEC_ID_DVB_TELETEXT) {
      return !!this.options.delegateTeletextSubtitles
    }
    if (codecId === AVCodecID.AV_CODEC_ID_ARIB_CAPTION) {
      return !!this.options.delegateAribSubtitles
    }
    if (codecId === AVCodecID.AV_CODEC_ID_XSUB) {
      return !!this.options.delegateXsubSubtitles
    }
    if (codecId === AVCodecID.AV_CODEC_ID_HDMV_PGS_SUBTITLE) {
      return this.options.delegateBitmapSubtitles !== false
    }
    if (codecId === AVCodecID.AV_CODEC_ID_DVD_SUBTITLE) {
      return !!this.options.delegateBitmapSubtitles
    }
    if ((codecId >= AVCodecID.AV_CODEC_ID_FIRST_AUDIO && codecId <= AVCodecID.AV_CODEC_ID_PCM_SGA)
      || (codecId >= AVCodecID.AV_CODEC_ID_ADPCM_IMA_QT && codecId <= AVCodecID.AV_CODEC_ID_ADPCM_XMD)
    ) {
      return true
    }
    return array.has(
      isMSE && (codecType === AVMediaType.AVMEDIA_TYPE_AUDIO || codecType === AVMediaType.AVMEDIA_TYPE_VIDEO)
        ? AVPlayerMSESupportedCodecs
        : AVPlayerSupportedCodecs,
      codecId
    )
  }

  /**
   * @hidden
   */
  private isAttachmentPicture(stream: AVStreamInterface) {
    return stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO
      && stream.disposition & AVDisposition.ATTACHED_PIC
  }

  /**
   * @hidden
   */
  private findBestStream(streams: AVStreamInterface[], mediaType: AVMediaType, isMSE: boolean = false) {
    const preferred = this.options.findBestStream?.(streams, mediaType)
    if (preferred) {
      return preferred
    }
    const ss = streams.filter((stream) => {
      return stream.codecpar.codecType === mediaType
    })
    if (ss.length) {
      if (ss.length === 1) {
        if (!isMSE || !this.isAttachmentPicture(ss[0])) {
          return ss[0]
        }
        return undefined
      }
      const defaultStream = ss.filter((stream) => !!(stream.disposition & AVDisposition.DEFAULT)
        && this.isCodecIdSupported(stream.codecpar.codecId, stream.codecpar.codecType, isMSE))
      if (defaultStream.length) {
        if (defaultStream.length === 1 || mediaType !== AVMediaType.AVMEDIA_TYPE_VIDEO) {
          return defaultStream[0]
        }
        // 优先播放动画
        const videoStream = defaultStream.find((stream) => stream.nbFrames !== 1n)
        if (videoStream) {
          return videoStream
        }
        return defaultStream[0]
      }
      let stream = ss.find((stream) => {
        return this.isCodecIdSupported(stream.codecpar.codecId, stream.codecpar.codecType, isMSE)
          && !this.isAttachmentPicture(stream)
      })
      if (stream) {
        return stream
      }
      stream = ss.find((stream) => {
        return !this.isAttachmentPicture(stream)
      })
      if (stream) {
        return stream
      }
      if (!isMSE || !this.isAttachmentPicture(ss[0])) {
        return ss[0]
      }
    }
  }

  private async checkUseMSE(options: AVPlayerPlayOptions, requestedAudio?: AVStreamInterface) {
    if (defined(ENABLE_MSE)) {
      if (!support.mse) {
        logger.warn('disable mse because of not support mse')
        return false
      }

      const videoStream = this.findBestStream(this.formatContext.streams, AVMediaType.AVMEDIA_TYPE_VIDEO, true)
      if (options.video && videoStream && requiresWasmVideoDecoder(videoStream.codecpar)) {
        return false
      }

      // 不支持 wasm
      if (!support.wasmPlayerSupported) {
        logger.warn('use mse because of not support wasm')
        return true
      }

      const audioStream = requestedAudio || this.findBestStream(this.formatContext.streams, AVMediaType.AVMEDIA_TYPE_AUDIO, true)

      // 检查音视频在 MediaSource 里面是否支持，不支持的只能使用 wasm 软解了
      const videoType = options.video && videoStream ? getMseVideoType(videoStream.codecpar) : undefined
      if (options.video && videoStream && !videoType) {
        logger.warn(`can not support mse for codec: ${getVideoMimeType(videoStream.codecpar)}, taskId: ${this.taskId}`)
        return false
      }
      if (options.audio && audioStream && !getMediaSource().isTypeSupported(getAudioMimeType(audioStream.codecpar))) {
        logger.warn(`can not support mse for codec: ${getAudioMimeType(audioStream.codecpar)}, taskId: ${this.taskId}`)
        return false
      }

      if (options.video && videoStream && videoStream.metadata[AVStreamMetadataKey.ENCRYPTION]
        || options.audio && audioStream && audioStream.metadata[AVStreamMetadataKey.ENCRYPTION]
      ) {
        // DRM 只能使用 mse 模式
        return true
      }

      if (this.formatContext.format === AVFormat.AVI) {
        // avi 封装层没有 pts，不能使用 mse
        return false
      }

      if (this.options.checkUseMSE) {
        return this.options.checkUseMSE(this.formatContext.streams)
      }
      if (options.preferMSE) {
        return true
      }

      if (videoStream && options.video) {
        // 在支持 Dolby Vision 的设备上强制使用 mse
        if (isDolbyVision(videoStream.codecpar)
          && videoType?.mime.includes('codecs="dv')
        ) {
          return true
        }

        // 目前 canvas 还不能渲染 hdr 视频，hdr 先使用 mse 播放
        // TODO 未来 canvas 支持 hdr 渲染之后去掉
        if (isHdr(videoStream.codecpar)) {
          logger.warn('use mse because of hdr')
          return true
        }
        if (this.isMediaStreamMode() && !support.trackGenerator) {
          // firefox 上 MediaStream 模式并且渲染在 worker 中使用 mse 来采集
          if (browser.firefox
            && (
              supportOffscreenCanvas()
                && (cheapConfig.USE_THREADS
                    && defined(ENABLE_THREADS)
                  || support.worker
                    && this.options.enableWorker
                )
            )
          ) {
            logger.warn('use mse because of cannot use captureStream in OffscreenCanvas on firefox')
            return true
          }
          // safari 在 MediaStream 模式下只能使用 canvas 来渲染
          if (browser.safari || os.ios) {
            logger.warn('disable mse because of cannot use captureStream in HTMLMediaElement on safari')
            return false
          }
        }

        // 1080p 以上使用 mse
        if (videoStream.codecpar.width * videoStream.codecpar.height > 1920 * 1080) {
          // 不支持 webcodec
          if (!support.videoDecoder) {
            logger.warn('use mse because of cannot use webcodec VideoDecoder with resolution more then 1080p')
            return true
          }
          // 1080p 以上在 MediaStream 模式下同时无法使用 trackGenerator 时使用 mse，否则渲染再采集会大量消耗 GPU 资源
          if (this.isMediaStreamMode() && !support.trackGenerator) {
            logger.warn('use mse because of cannot use MediaStreamTrackGenerator with resolution more then 1080p in MediaStream mode')
            return true
          }

          let extradata = null
          if (videoStream.codecpar.extradata !== nullptr) {
            extradata = mapUint8Array(videoStream.codecpar.extradata, reinterpret_cast<size>(videoStream.codecpar.extradataSize))
          }

          try {
            // 检查视频格式是否支持硬解，不支持使用 mse
            const config = {
              codec: getVideoCodec(videoStream.codecpar),
              codedWidth: videoStream.codecpar.width,
              codedHeight: videoStream.codecpar.height,
              description: (videoStream.codecpar.flags & AVCodecParameterFlags.AV_CODECPAR_FLAG_H26X_ANNEXB) ? undefined : extradata,
              hardwareAcceleration: getHardwarePreference(true)
            }
            if (!config.description) {
              // description 不是 arraybuffer 会抛错
              delete config.description
            }
            const isWebcodecSupport = await VideoDecoder.isConfigSupported(config)
            if (!isWebcodecSupport.supported) {
              logger.warn('use mse because of cannot use webcodec hardwareAcceleration VideoDecoder with resolution more then 1080p')
              return true
            }
          }
          catch (e) {}
        }
        else if (videoStream.codecpar.width * videoStream.codecpar.height === 1920 * 1080) {
          // safari 1080p@30fps 无法在 worker 中解码
          if ((browser.safari && !browser.checkVersion(browser.version, '16.1', true)
              || os.ios && !browser.checkVersion(os.version, '16.1', true)
          )
            && avQ2D(videoStream.codecpar.framerate) > 30
          ) {
            return true
          }
        }
      }
    }
    else {
      logger.warn('player built without enable mse')
    }
    return false
  }

  private createCanvas() {
    const canvas = document.createElement('canvas')
    canvas.id = 'avplayer-canvas-' + generateUUID()
    canvas.className = 'avplayer-canvas'
    canvas.style.cssText = `
      width: 100%;
      height: 100%;
    `
    canvas.ondragstart = () => false

    Object.defineProperty(canvas, 'currentTime', {
      enumerable: true,
      configurable: false,
      get: () => {
        return Number(this.currentTime) / 1000
      },
      set: (time: number) => {
        this.seek(static_cast<int64>(Math.floor(time * 1000)))
      }
    })

    return canvas
  }

  private createVideo() {
    if (this.video && !this.isMediaStreamMode()) {
      (this.options.container as HTMLDivElement).removeChild(this.video)
    }
    const video = document.createElement('video')
    video.autoplay = true
    video.playsInline = true
    video.className = 'avplayer-video'
    video.style.cssText = `
      width: 100%;
      height: 100%;
    `
    if (!this.isMediaStreamMode()) {
      (this.options.container as HTMLDivElement).appendChild(video)
    }
    this.video = video
  }

  private createAudio() {
    if (this.audio && !this.isMediaStreamMode()) {
      (this.options.container as HTMLDivElement).removeChild(this.audio)
    }
    const audio = document.createElement('audio')
    audio.autoplay = true
    audio.className = 'avplayer-audio'
    if (!this.isMediaStreamMode()) {
      (this.options.container as HTMLDivElement).appendChild(audio)
    }
    this.audio = audio
  }

  private handleChangingStreamPending() {
    const currentTime = Number(this.currentTime) / 1000
    const notRun: {
      pending: PromisePending
      mediaType: AVMediaType
      start: number
    }[] = []
    this.changingStreamPending.forEach((task) => {
      if (task.start <= currentTime) {
        task.pending.resolve()
      }
      else {
        notRun.push(task)
      }
    })
    this.changingStreamPending = notRun
    if (!this.changingStreamPending.length) {
      this.handleChangingStreamPendingTimer.stop()
    }
  }

  private handleTimeupdate(element: HTMLAudioElement | HTMLVideoElement) {
    let lastNotifyTime = 0
    element.ontimeupdate = () => {
      const time = element.currentTime
      if (Math.abs(time - lastNotifyTime) >= 1) {
        if (this.status === AVPlayerStatus.PLAYED) {
          this.fire(eventType.TIME, [this.currentTime])
          AVPlayer.MSEThread.setCurrentTime(this.taskId, time)
        }
        lastNotifyTime = time
      }
    }
    element.onended = () => {
      // an MSE seek may call endOfStream() before it moves the element: the ended that follows is not the end
      if (this.status === AVPlayerStatus.SEEKING) {
        return
      }
      this.audioEnded = true
      this.videoEnded = true
      this.handleEnded()
    }
    element.onwaiting = () => {
      if (this.audio === element) {
        this.GlobalData.stats.audioStutter++
      }
      else {
        this.GlobalData.stats.audioStutter++
        this.GlobalData.stats.videoStutter++
      }
    }
    element.oncanplay = () => {
      if (this.status === AVPlayerStatus.PLAYED) {
        element.play()
      }
    }
    element.onencrypted = async (event) => {
      if (this.drmSession) {
        return
      }
      this.drmSession = element.mediaKeys.createSession()
      this.drmSession.onmessage = async (event) => {
        let url: string
        if (this.isDash()) {
          if (this.hasVideo()) {
            const protection = await AVPlayer.IOThread.getCurrentProtection(this.taskId, AVMediaType.AVMEDIA_TYPE_VIDEO)
            if (protection?.url) {
              url = protection.url
            }
          }
          if (!url && this.hasAudio()) {
            const protection = await AVPlayer.IOThread.getCurrentProtection(this.taskId, AVMediaType.AVMEDIA_TYPE_AUDIO)
            if (protection?.url) {
              url = protection.url
            }
          }
        }
        let license: BufferSource
        if (this.options.drmSystemOptions?.onRequest) {
          license = await this.options.drmSystemOptions.onRequest(this.drmSystemKey, event.messageType, event.message, url)
        }
        else if (this.options.drmSystemOptions.requestUrl) {
          license = await fetch(this.options.drmSystemOptions.requestUrl, {
            method: this.options.drmSystemOptions?.method ?? 'POST',
            headers: this.options.drmSystemOptions?.header,
            body: event.message
          }).then((res) => res.arrayBuffer())
        }
        else if (url) {
          license = await fetch(url, {
            method: this.options.drmSystemOptions?.method ?? 'POST',
            headers: this.options.drmSystemOptions?.header ?? {
              'Content-Type': 'application/json'
            },
            body: event.message
          }).then((res) => res.arrayBuffer())
        }
        if (license) {
          await this.drmSession.update(license)
        }
      }
      let initDataType = event.initDataType
      let initData = event.initData
      if (this.drmSystemKey === DRMType.CLEARKEY) {
        const kids: string[] = []
        if (this.selectedAudioStream) {
          const encryption = this.selectedAudioStream.metadata[AVStreamMetadataKey.ENCRYPTION] as AVStreamMetadataEncryption
          if (encryption?.kid) {
            kids.push(kid2Base64(encryption.kid))
          }
        }
        if (this.selectedVideoStream) {
          const encryption = this.selectedVideoStream.metadata[AVStreamMetadataKey.ENCRYPTION] as AVStreamMetadataEncryption
          if (encryption?.kid) {
            const k = kid2Base64(encryption.kid)
            if (k !== kids[0]) {
              kids.push(k)
            }
          }
        }
        initDataType = 'keyids'
        initData = text.encode(JSON.stringify({
          kids
        })).buffer as ArrayBuffer
      }
      await this.drmSession.generateRequest(initDataType, initData)
    }

    if (element instanceof HTMLVideoElement) {
      element.onresize = () => {
        this.GlobalData.stats.width = element.videoWidth
        this.GlobalData.stats.height = element.videoHeight
      }
    }
  }

  private async replayTo(timestamp: int64) {
    return this.updateSubtitles(() => this.replayMedia(timestamp))
  }

  private async replayMedia(timestamp: int64) {
    if (defined(ENABLE_SUBTITLE_RENDER)) {
      await this.prepareSubtitleSeek()
    }

    let seekedTimestamp = NOPTS_VALUE_BIGINT

    if (defined(ENABLE_PROTOCOL_DASH) && this.isDash()
      || defined(ENABLE_PROTOCOL_HLS) && this.isHls()
    ) {
      if (!this.subTaskId || this.selectedAudioStream) {
        seekedTimestamp = await AVPlayer.DemuxerThread.seek(this.taskId, timestamp, AVSeekFlags.TIMESTAMP)
      }
      if (this.subTaskId && this.selectedVideoStream) {
        const ts = await AVPlayer.DemuxerThread.seek(this.subTaskId, timestamp, AVSeekFlags.TIMESTAMP)
        if (seekedTimestamp === NOPTS_VALUE_BIGINT) {
          seekedTimestamp = ts
        }
      }
    }
    else {
      seekedTimestamp = await AVPlayer.DemuxerThread.seek(this.taskId, timestamp, AVSeekFlags.FRAME)
    }

    if (defined(ENABLE_SUBTITLE_RENDER)) {
      await this.seekIndependentSubtitles(timestamp)
    }

    if (seekedTimestamp < 0n) {
      return seekedTimestamp
    }

    this.fire(eventType.TIME, [seekedTimestamp > timestamp ? seekedTimestamp : timestamp])

    if (defined(ENABLE_MSE) && this.useMSE) {
      this.detachMediaSource?.()
      await AVPlayer.MSEThread.restart(this.taskId, seekedTimestamp > timestamp ? seekedTimestamp : timestamp)
      const mediaSource = await AVPlayer.MSEThread.getMediaSource(this.taskId)
      if (mediaSource) {
        this.detachMediaSource = attachMediaSource(
          this.video || this.audio, mediaSource,
          await AVPlayer.MSEThread.isManagedMediaSource(this.taskId), this.nativeHlsUrl
        )
        if (this.video) {
          this.video.currentTime = static_cast<double>(seekedTimestamp > timestamp ? seekedTimestamp : timestamp) / 1000
          this.video.playbackRate = this.playRate
        }
        else if (this.audio) {
          this.audio.currentTime = static_cast<double>(seekedTimestamp > timestamp ? seekedTimestamp : timestamp) / 1000
          this.audio.playbackRate = this.playRate
        }
        await Promise.all([
          this.video?.play(),
          this.audio?.play()
        ])
      }
    }
    else {
      let maxQueueLength = 20
      this.formatContext.streams.forEach((stream) => {
        if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
          maxQueueLength = Math.max(Math.ceil(avQ2D(stream.codecpar.framerate)), maxQueueLength)
        }
      })
      if (this.audioDecoder2AudioRenderChannel) {
        await AVPlayer.AudioDecoderThread.resetTask(this.taskId)
        await AVPlayer.AudioRenderThread.syncSeekTime(
          this.taskId,
          seekedTimestamp >= 0 ? (seekedTimestamp > timestamp ? seekedTimestamp : timestamp) : NOPTS_VALUE_BIGINT,
          maxQueueLength
        )
        this.audioEnded = await AVPlayer.AudioRenderThread.isEnd(this.taskId)
        if (!this.audioEnded) {
          await AVPlayer.AudioRenderThread.restart(this.taskId)
          this.controller.setTimeUpdateListenType(AVMediaType.AVMEDIA_TYPE_AUDIO)
        }
      }

      if (this.audioSourceNode && !this.audioEnded) {
        await this.audioSourceNode.request('restart')
        if (AVPlayer.audioContext.state === 'suspended'
          // @ts-ignore
          || AVPlayer.audioContext.state === 'interrupted'
        ) {
          await AVPlayer.AudioRenderThread.fakePlay(this.taskId)
        }
      }

      if (this.videoDecoder2VideoRenderChannel) {
        await this.VideoDecoderThread.resetTask(this.taskId)
        await this.VideoRenderThread.beforeSeek(this.taskId)
        await this.VideoRenderThread.syncSeekTime(
          this.taskId,
          seekedTimestamp > timestamp ? seekedTimestamp : timestamp,
          maxQueueLength
        )
        this.videoEnded = await this.VideoRenderThread.isEnd(this.taskId)
        if (!this.videoEnded) {
          await this.VideoRenderThread.restart(this.taskId)
        }
      }
    }

    if (defined(ENABLE_SUBTITLE_RENDER)) {
      this.startSubtitles()
    }

    return seekedTimestamp > timestamp ? seekedTimestamp : timestamp
  }

  private async handleEnded() {
    if (this.audioEnded && this.videoEnded) {

      logger.info(`player ended, taskId: ${this.taskId}`)

      if (this.options.loop && !this.isLive_) {

        logger.info(`loop play, taskId: ${this.taskId}`)

        await this.replayTo(0n)
      }
      else {
        this.status = AVPlayerStatus.ENDED
        this.fire(eventType.ENDED)
        this.changingStreamPending.length = 0
      }
    }
  }

  /**
   * 当前播放的源是否是 hls
   * 
   * @returns 
   */
  public isHls() {
    return this.ext === 'm3u8' || this.ext === 'm3u'
  }

  /**
   * 当前播放的源是否是 dash
   * 
   * @returns 
   */
  public isDash() {
    return this.ext === 'mpd'
  }

  /**
   * 获取最小开始时间
   * 
   * @returns 
   */
  public getMinStartPTS() {
    let minPTS = NOPTS_VALUE_BIGINT
    for (const stream of this.formatContext.streams) {
      if (stream.startTime !== NOPTS_VALUE_BIGINT) {
        if (minPTS === NOPTS_VALUE_BIGINT) {
          minPTS = avRescaleQ(stream.startTime, stream.timeBase, AV_MILLI_TIME_BASE_Q)
        }
        else {
          minPTS = bigint.min(minPTS, avRescaleQ(stream.startTime, stream.timeBase, AV_MILLI_TIME_BASE_Q))
        }
      }
    }
    if (minPTS < 1000n) {
      return 0n
    }
    return minPTS
  }

  private async getResource(type: 'decoder' | 'resampler' | 'stretchpitcher', codecId?: AVCodecID, mediaType?: AVMediaType) {
    const key = codecId != null ? `${type}-${codecId}` : type

    if (AVPlayer.Resource.has(key)) {
      return AVPlayer.Resource.get(key)
    }

    const wasmUrl = this.options.getWasm
      ? this.options.getWasm(type, codecId, mediaType)
      : getWasmUrl(
        this.options.wasmBaseUrl ?? `https://cdn.jsdelivr.net/gh/zhaohappy/libmedia@${defined(VERSION).split('-')[0].replace(/^[v|n]/, '')}/dist`,
        type,
        codecId
      )

    if (wasmUrl) {
      let resource: WebAssemblyResource | ArrayBuffer
      // safari 16 以下不支持将 WebAssembly.Module 传递到 worker 中
      // 所以这里选择将 buffer 传递到 worker 中编译
      if ((browser.safari && !browser.checkVersion(browser.version, '16.4', true)
          || os.ios && !browser.checkVersion(os.version, '16.4', true)
      )
        && (is.string(wasmUrl) || is.arrayBuffer(wasmUrl))
      ) {
        if (is.string(wasmUrl)) {
          const params: Data = {
            method: 'GET',
            headers: {},
            mode: 'cors',
            cache: 'default',
            referrerPolicy: 'no-referrer-when-downgrade'
          }
          const response = await fetch(wasmUrl, params)
          resource = await readWasmResponse(response)
        }
        else {
          resource = wasmUrl
        }
      }
      else {
        resource = await compileResource(wasmUrl, mediaType === AVMediaType.AVMEDIA_TYPE_VIDEO)
      }

      AVPlayer.Resource.set(key, resource)

      return resource
    }
  }

  private async getStreamDecoderResource(stream: AVStreamInterface) {
    const codecpar = stream.codecpar
    return resolveDecoderResource(
      () => this.getResource('decoder', codecpar.codecId, codecpar.codecType),
      async () => {
        if (!this.options.enableWebCodecs || this.isAttachmentPicture(stream)) {
          return false
        }
        if (codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
          return support.audioDecoder && WebAudioDecoder.isSupported(codecpar)
        }
        if (!support.videoDecoder) {
          return false
        }
        if (this.options.enableHardware && await WebVideoDecoder.isSupported(codecpar, true)) {
          return true
        }
        return WebVideoDecoder.isSupported(codecpar, false)
      },
      dumpUtils.dumpCodecName(codecpar.codecType, codecpar.codecId)
    ).catch((error) => {
      if (this.status === AVPlayerStatus.CHANGING) {
        this.status = this.lastStatus
      }
      throw error
    })
  }

  private updateSubtitles<T>(action: () => Promise<T>): Promise<T> {
    const generation = this.subtitleGeneration
    const next = this.subtitleUpdate.then(() => {
      if (this.stopPending || this.subtitleGeneration !== generation) {
        throw Error('Subtitle session ended')
      }
      return action()
    })
    this.subtitleUpdate = next.then(() => {}, () => {})
    return next
  }

  private openClosedCaptions() {
    this.closedCaptions = this.options.delegateClosedCaptions ? new ClosedCaptionStore((track) => {
      const current = track.service
      const ordinal = this.subtitleSources.length
      this.subtitleSources.push({
        kind: 'caption', id: 0x50000000 + ordinal, index: 0x50000000 + ordinal,
        caption: track, language: current.language, title: current.title
      })
      this.fire(eventType.SUBTITLE_STREAMS_CHANGE)
    }) : undefined
  }

  private discoverClosedCaptions(streams: AVStreamInterface[]) {
    if (!this.closedCaptions) {
      return
    }
    const probe = new ClosedCaptionStore((track) => this.closedCaptions.declare(track.service))
    for (const stream of streams) {
      for (const service of stream.metadata.captionServices || []) {
        this.closedCaptions.declare({ ...service, source: stream.id, format: 'cea708' })
      }
      for (const sample of stream.metadata.captionProbe || []) {
        probe.push(sample)
      }
      delete stream.metadata.captionProbe
    }
  }

  public onClosedCaptions(taskId: string, frames: CaptionFrame[], reset: boolean) {
    if (!this.closedCaptions || this.stopPending || (taskId !== this.taskId && taskId !== this.subTaskId)) {
      return
    }
    if (reset) {
      this.closedCaptions.reset()
    }
    for (const frame of frames) {
      this.closedCaptions.push(frame)
    }
  }

  private addSubtitleStreams(streams: AVStreamInterface[], taskId: string, external = false) {
    for (const stream of streams) {
      if (stream.codecpar.codecType !== AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
        continue
      }
      if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_EIA_608) {
        continue
      }
      this.subtitleSources.push({
        id: stream.id, index: stream.index, taskId, stream, kind: external ? 'external' : 'embedded',
        language: stream.metadata[AVStreamMetadataKey.LANGUAGE] as string,
        title: stream.metadata[AVStreamMetadataKey.TITLE] as string
      })
    }
  }

  private async requestSubtitle(index: SubtitleSlot, start: (signal: AbortSignal) => Promise<void>, signal?: AbortSignal) {
    if (signal?.aborted) {
      throw signal.reason
    }
    const requests = this.subtitleRequests[index]
    const controller = new AbortController()
    const cancel = () => controller.abort(signal.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    requests.add(controller)
    try {
      await this.updateSubtitles(async () => {
        if (controller.signal.aborted) {
          throw controller.signal.reason
        }
        await start(controller.signal)
      })
    }
    finally {
      signal?.removeEventListener('abort', cancel)
      requests.delete(controller)
    }
  }

  private async openSubtitleRendition(source: SubtitleSource, signal?: AbortSignal) {
    const taskId = generateUUID()
    const parent = this.taskId
    const cancel = () => {
      AVPlayer.IOThread.closeSubtitleChannel(parent, taskId).catch(() => {})
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      if (!await AVPlayer.IOThread.openSubtitleChannel(parent, taskId, source.index, source.language, source.title)) {
        throw Error('Subtitle rendition unavailable')
      }
      source.taskId = taskId
      if (signal?.aborted) {
        throw signal.reason
      }
      const ret = await AVPlayer.DemuxerThread.registerTask({
        taskId, mainTaskId: this.taskId, flags: this.subtitleFlags,
        format: Ext2Format[this.ext], stats: addressof(this.GlobalData.stats), isLive: this.isLive_,
        ioloaderOptions: { mediaType: AVMediaType.AVMEDIA_TYPE_SUBTITLE, subtitleChannel: taskId },
        formatOptions: { preserveSubtitleDocuments: this.options.delegateDocumentSubtitles },
        avpacketList: addressof(this.GlobalData.avpacketList),
        avpacketListMutex: addressof(this.GlobalData.avpacketListMutex)
      })
      if (ret < 0 || await AVPlayer.DemuxerThread.openStream(taskId) < 0) {
        throw Error('Cannot open subtitle rendition')
      }
      const context = await AVPlayer.DemuxerThread.analyzeStreams(taskId)
      if (is.number(context)) {
        throw Error('Cannot analyze subtitle rendition')
      }
      const stream = context.streams.find((item) => item.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_SUBTITLE)
      if (!stream || !this.isCodecIdSupported(stream.codecpar.codecId, AVMediaType.AVMEDIA_TYPE_SUBTITLE)) {
        throw Error('Unsupported subtitle rendition')
      }
      if (signal?.aborted) {
        throw signal.reason
      }
      stream.id = source.id
      if (source.language) {
        stream.metadata[AVStreamMetadataKey.LANGUAGE] = source.language
      }
      if (source.title) {
        stream.metadata[AVStreamMetadataKey.TITLE] = source.title
      }
      source.stream = stream
      this.formatContext.streams.push(stream)
    }
    catch (error) {
      if (source.taskId === taskId) {
        await this.closeSubtitleRendition(source)
      }
      if (signal?.aborted) {
        throw signal.reason
      }
      throw error
    }
    finally {
      signal?.removeEventListener('abort', cancel)
    }
  }

  private async closeSubtitleRendition(source: SubtitleSource) {
    if (source.kind !== 'rendition' || !source.taskId) {
      return
    }
    const taskId = source.taskId
    source.taskId = null
    source.running = false
    this.formatContext.streams = this.formatContext.streams.filter((stream) => stream !== source.stream)
    source.stream = null
    if (this.subtitleTaskId === taskId) {
      this.subtitleTaskId = ''
    }
    await AVPlayer.IOThread.closeSubtitleChannel(this.taskId, taskId)
    await AVPlayer.DemuxerThread.unregisterTask(taskId)
  }

  private async releaseSubtitle(slot: SubtitleState) {
    const { render, source } = slot
    slot.caption = undefined
    if (!render) {
      return
    }
    slot.render = null
    await render.beforeSeek()
    await AVPlayer.DemuxerThread.disconnectSubtitle(source.taskId, source.stream.index)
    render.destroy()
    await this.closeSubtitleRendition(source)
  }

  private async positionSubtitle(source: SubtitleSource, position: bigint) {
    if (source.kind === 'embedded' || source.kind === 'rendition' && this.isLive_) {
      if (await AVPlayer.DemuxerThread.replaySubtitle(source.taskId, source.stream.index, position) !== true) {
        throw Error('Cannot replay subtitle stream')
      }
    }
    else if (source.kind === 'external' || !this.isLive_) {
      const flags = source.kind === 'external' ? AVSeekFlags.FRAME : AVSeekFlags.TIMESTAMP
      const result = await AVPlayer.DemuxerThread.seek(source.taskId, position < 0n ? 0n : position, flags, source.stream.index)
      if (result < 0n) {
        throw Error('Cannot seek subtitle stream')
      }
    }
  }

  private async attachSubtitle(source: SubtitleSource, index: SubtitleSlot, signal: AbortSignal) {
    if (this.isMediaStreamMode()) {
      throw Error('Subtitle rendering requires a video surface')
    }
    const slot = this.subtitleSlots[index]
    const other = this.subtitleSlots[1 - index]
    if (slot.source === source && (slot.render || slot.caption)) {
      return
    }
    if ((other.render || other.caption) && other.source === source) {
      throw Error('Subtitle stream is already selected')
    }
    if (signal.aborted) {
      throw signal.reason
    }
    if (source.kind === 'caption') {
      if (!this.closedCaptions || !source.caption || this.stopPending) {
        throw Error('Closed captions unavailable')
      }
      await this.releaseSubtitle(slot)
      slot.source = source
      slot.caption = source.caption.cursor()
      if (index === 0) {
        this.subtitleTaskId = ''
      }
      return
    }
    if (source.kind === 'rendition' && !source.stream) {
      await this.openSubtitleRendition(source, signal)
    }
    const { stream, taskId } = source
    if (!stream || !this.isCodecIdSupported(stream.codecpar.codecId, stream.codecpar.codecType)) {
      throw Error('Unsupported subtitle stream')
    }

    // Prepare the replacement before releasing the old one. A failed
    // external fetch or unplayable rendition leaves both current tracks live.
    let render: SubtitleRender
    let connected = false
    const parent = this.taskId
    const cancel = () => {
      AVPlayer.IOThread.closeSubtitleChannel(parent, taskId).catch(() => {})
    }
    if (source.kind === 'rendition') {
      signal.addEventListener('abort', cancel, { once: true })
    }
    try {
      if (signal.aborted) {
        throw signal.reason
      }
      render = new (await import('./subtitle/SubtitleRender')).default({
        delegateBitmapSubtitles: this.options.delegateBitmapSubtitles,
        documentFormat: this.documentFormat(stream),
        dom: this.canvas || this.video || this.options.container as HTMLDivElement,
        getCurrentTime: () => this.currentTime,
        avpacketList: addressof(this.GlobalData.avpacketList),
        avpacketListMutex: addressof(this.GlobalData.avpacketListMutex),
        codecpar: stream.codecpar,
        container: this.options.container as HTMLDivElement,
        videoWidth: this.selectedVideoStream?.codecpar.width ?? 0,
        videoHeight: this.selectedVideoStream?.codecpar.height ?? 0
      })
      render.setDemuxTask(taskId)
      render.setDelay(static_cast<int64>(slot.delay))
      const position = (this.seekedTimestamp >= 0n ? this.seekedTimestamp : this.currentTime) - render.getDelay() - render.getPreroll()
      const port = render.getDemuxerPort(taskId)
      // Worker exceptions can arrive as numeric error codes. Never install a
      // renderer on a discarded port: neither pull nor cancelPull could finish.
      const ready = await AVPlayer.DemuxerThread.connectStreamTask.transfer(port).invoke(taskId, stream.index, port, position)
      if (ready !== true) {
        throw Error('Cannot connect subtitle stream')
      }
      connected = true
      if (source.kind !== 'embedded') {
        if (source.running || position > 0n) {
          await this.positionSubtitle(source, position)
        }
        if (!source.running) {
          await AVPlayer.DemuxerThread.startDemux(taskId, source.kind === 'rendition' && this.isLive_, 10)
          source.running = true
        }
      }
      if (this.stopPending) {
        throw Error('Subtitle session ended')
      }
      if (signal.aborted) {
        throw signal.reason
      }
      // Commit ownership atomically. Late aborts must never tear down a
      // successfully installed renderer or a subsequent use of this slot.
      signal.removeEventListener('abort', cancel)
      await this.releaseSubtitle(slot)
      slot.source = source
      slot.render = render
      if (source.kind === 'rendition' && index === 0) {
        this.subtitleTaskId = taskId
      }
      else if (index === 0 || this.subtitleTaskId === taskId) {
        this.subtitleTaskId = ''
      }
      if (this.status !== AVPlayerStatus.PLAYING) {
        render.start()
      }
    }
    catch (error) {
      if (connected) {
        await AVPlayer.DemuxerThread.disconnectSubtitle(taskId, stream.index)
      }
      render?.destroy()
      await this.closeSubtitleRendition(source)
      if (signal.aborted) {
        throw signal.reason
      }
      throw error
    }
    finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  private async prepareSubtitleSeek() {
    await Promise.all(this.subtitleSlots.map((slot) => slot.render?.beforeSeek()))
    const offsets: [number, number][] = []
    for (const slot of this.subtitleSlots) {
      if (slot.render && slot.source.kind === 'embedded' && slot.source.taskId === this.taskId) {
        offsets.push([slot.source.stream.index, slot.delay + Number(slot.render.getPreroll())])
      }
    }
    await AVPlayer.DemuxerThread.setSubtitleDelays(this.taskId, offsets)
  }

  private async seekIndependentSubtitles(time: bigint) {
    await Promise.all(this.subtitleSlots.map(async ({ render, source }) => {
      if (!render || source.kind === 'embedded') {
        return
      }
      await this.positionSubtitle(source, time - render.getDelay() - render.getPreroll()).catch(() => {
        logger.warn('Failed to seek a subtitle stream')
      })
    }))
  }

  private startSubtitles() {
    this.subtitleSlots.forEach((slot) => slot.render?.start())
  }

  /**
   * 加载外挂字幕
   * 
   * @param externalSubtitle 
   * @returns 
   */
  public async loadExternalSubtitle(externalSubtitle: ExternalSubtitle) {

    if (this.status === AVPlayerStatus.DESTROYING || this.status === AVPlayerStatus.DESTROYED) {
      logger.fatal('player has already destroyed')
    }

    if (!externalSubtitle.source) {
      logger.fatal('external subtitle must has source')
    }

    if (this.externalSubtitleTasks.some((task) => task.source === externalSubtitle.source)) {
      logger.warn('external subtitle has already loaded')
      return
    }

    const taskId = generateUUID()

    const ioloader2DemuxerChannel = createMessageChannel(this.options.enableWorker)

    const externalSubtitleTask: ExternalSubtitleTask = object.extend({
      taskId,
      streamId: -1,
      ioloader2DemuxerChannel
    }, externalSubtitle)

    let ext = ''
    let ret = 0

    let flags = 0

    if (is.string(externalSubtitle.source)) {
      flags |= IOFlags.NETWORK
      ext = urlUtils.parse(externalSubtitle.source).file.split('.').pop()
      ret = await AVPlayer.IOThread.registerTask
        .transfer(ioloader2DemuxerChannel.port1)
        .invoke({
          type: IOType.Fetch,
          info: {
            url: externalSubtitle.source
          },
          range: {
            from: -1,
            to: -1
          },
          taskId: taskId,
          options: {
            isLive: this.isLive_
          },
          rightPort: ioloader2DemuxerChannel.port1,
          stats: addressof(this.GlobalData.stats)
        })
    }
    else {
      ext = externalSubtitle.source.name.split('.').pop()
      ret = await AVPlayer.IOThread.registerTask
        .transfer(ioloader2DemuxerChannel.port1)
        .invoke({
          type: IOType.File,
          info: {
            file: externalSubtitle.source
          },
          range: {
            from: -1,
            to: -1
          },
          taskId: taskId,
          options: {
            isLive: this.isLive_
          },
          rightPort: ioloader2DemuxerChannel.port1,
          stats: addressof(this.GlobalData.stats)
        })
    }

    if (ret < 0) {
      logger.fatal(`register io task failed, ret: ${ret}, taskId: ${this.taskId}`)
    }

    await AVPlayer.DemuxerThread.registerTask.transfer(ioloader2DemuxerChannel.port2)
      .invoke({
        taskId: taskId,
        leftPort: ioloader2DemuxerChannel.port2,
        format: Ext2Format[ext],
        formatOptions: { preserveSubtitleDocuments: this.options.delegateDocumentSubtitles },
        stats: nullptr,
        isLive: false,
        flags,
        avpacketList: addressof(this.GlobalData.avpacketList),
        avpacketListMutex: addressof(this.GlobalData.avpacketListMutex)
      })

    ret = await AVPlayer.DemuxerThread.openStream(taskId)
    if (ret < 0) {
      logger.fatal(`open external subtitle failed, ret: ${ret}, taskId: ${taskId}`)
    }
    let formatContext = await AVPlayer.DemuxerThread.analyzeStreams(taskId)
    if (is.number(formatContext)) {
      logger.fatal(`analyze stream failed, ret: ${formatContext}`)
      return
    }
    else if (!formatContext.streams.length) {
      logger.fatal('not found any stream')
    }

    const stream = formatContext.streams[0]

    this.formatContext.streams.push(stream)

    externalSubtitleTask.streamId = stream.id

    if (externalSubtitle.lang) {
      stream.metadata[AVStreamMetadataKey.LANGUAGE] = externalSubtitle.lang
    }
    if (externalSubtitle.title) {
      stream.metadata[AVStreamMetadataKey.TITLE] = externalSubtitle.title
    }

    const handleStatus = this.status === AVPlayerStatus.PAUSED
      || this.status === AVPlayerStatus.PLAYED
      || this.status === AVPlayerStatus.SEEKING
      || this.status === AVPlayerStatus.CHANGING

    this.externalSubtitleTasks.push(externalSubtitleTask)
    this.addSubtitleStreams([stream], taskId, true)
    if (defined(ENABLE_SUBTITLE_RENDER) && handleStatus && !this.subtitleSlots[0].source && !this.isMediaStreamMode()) {
      await this.selectSubtitle(stream.id)
    }

    this.fire(eventType.STREAM_UPDATE)

    return 0
  }

  /**
   * 加载媒体源，分析流信息
   * 
   * @param source 媒体源，支持 url、File 和自定义 CustomIOLoader
   * @param options 配置项
   */
  public async load(source: string | File | CustomIOLoader, options: AVPlayerLoadOptions = {}) {

    if (this.status !== AVPlayerStatus.STOPPED
      && this.status !== AVPlayerStatus.ENDED
      && this.status !== AVPlayerStatus.PAUSED
      && this.status !== AVPlayerStatus.PLAYED
      && this.status !== AVPlayerStatus.LOADED
    ) {
      logger.fatal('cannot call load on player status without (stopped, ended, paused, played, loaded)')
    }

    if (this.status === AVPlayerStatus.ENDED
      || this.status === AVPlayerStatus.PAUSED
      || this.status === AVPlayerStatus.PLAYED
      || this.status === AVPlayerStatus.LOADED
    ) {
      logger.info(`call stop before load because of player status ${this.status}`)
      await this.stop(true)
    }

    logger.info(`call load, taskId: ${this.taskId}`)

    this.status = AVPlayerStatus.LOADING
    this.nativeHlsUrl = options.nativeHlsUrl
    this.fire(eventType.LOADING)
    if (is.boolean(options.isLive)) {
      this.isLive_ = options.isLive
    }
    else {
      // 没有使用 AVPlayerOptions 里面的值
      this.isLive_ = !!this.options.isLive
    }

    this.controller = new Controller(this, this.options.enableWorker)
    this.ioloader2DemuxerChannel = createMessageChannel(this.options.enableWorker)

    memset(addressof(this.GlobalData.stats), 0, sizeof(Stats))
    this.externalSubtitleTasks.length = 0
    this.subtitleSources.length = 0
    this.openClosedCaptions()

    await AVPlayer.startDemuxPipeline(this.options.enableWorker)

    // stop() must be able to interrupt a custom reader during openStream or probing.
    this.source = source

    let flags = 0
    let ret = 0

    if (is.string(source)) {
      flags |= IOFlags.NETWORK
      let { info, type, ext } = await analyzeUrlIOLoader(source, options.ext, options.http)
      this.ext = ext

      // 注册一个 url io 任务
      ret = await AVPlayer.IOThread.registerTask
        .transfer(this.ioloader2DemuxerChannel.port1)
        .invoke({
          type,
          info: {
            ...info,
            httpOptions: options.http,
            webtransportOptions: options.webtransport,
            websocketOptions: options.websocket,
            uri: options.uri
          },
          range: {
            from: -1,
            to: -1
          },
          taskId: this.taskId,
          options: object.extend({}, options.ioLoaderOptions || {}, {
            isLive: this.isLive_
          }),
          rightPort: this.ioloader2DemuxerChannel.port1,
          stats: addressof(this.GlobalData.stats)
        })
    }
    else if (source instanceof File) {
      this.isLive_ = false
      this.ext = source.name.split('.').pop()
      // 注册一个文件 io 任务
      ret = await AVPlayer.IOThread.registerTask
        .transfer(this.ioloader2DemuxerChannel.port1)
        .invoke({
          type: IOType.File,
          info: {
            file: source
          },
          range: {
            from: -1,
            to: -1
          },
          taskId: this.taskId,
          options: object.extend({}, options.ioLoaderOptions || {}, {
            isLive: false
          }),
          rightPort: this.ioloader2DemuxerChannel.port1,
          stats: addressof(this.GlobalData.stats)
        })
    }
    else if (source instanceof CustomIOLoader) {
      flags |= source.flags || 0
      this.ext = source.ext
      this.ioIPCPort = new IPCPort(this.ioloader2DemuxerChannel.port1)
      this.ioIPCPort.on(REQUEST, async (request: RpcMessage) => {
        switch (request.method) {
          case 'open': {
            try {
              const ret = await source.open()
              if (ret < 0) {
                logger.error(`custom loader open error, ${ret}, taskId: ${this.taskId}`)
                this.ioIPCPort.reply(request, null, ret)
                break
              }
              this.ioIPCPort.reply(request, ret)
            }
            catch (error) {
              logger.error(`loader open error, ${error}, taskId: ${this.taskId}`)
              this.ioIPCPort.reply(request, null, error)
            }
            break
          }
          case 'read': {
            const pointer = request.params.pointer
            const length = request.params.length
            const ioloaderOptions = request.params.ioloaderOptions

            const buffer = AVPlayer.IODemuxProxy ? new Uint8Array(length) : mapSafeUint8Array(pointer, length)

            try {
              const len = await source.read(buffer, ioloaderOptions)
              if (len < 0) {
                this.ioIPCPort.reply(request, len, null)
              }
              else {
                this.GlobalData.stats.bufferReceiveBytes += static_cast<int64>(len)
                this.ioIPCPort.reply(request, AVPlayer.IODemuxProxy ? (buffer as Uint8Array).subarray(0, len) : len, null, AVPlayer.IODemuxProxy ? [buffer.buffer] : null)
              }
            }
            catch (error) {
              logger.error(`loader read error, ${error}, taskId: ${this.taskId}`)
              this.ioIPCPort.reply(request, errorType.DATA_INVALID)
            }

            break
          }

          case 'write': {
            const pointer = request.params.pointer
            const length = request.params.length

            assert(pointer)
            assert(length)

            const buffer = mapSafeUint8Array(pointer, length)

            try {
              const ret = await source.write(buffer)
              this.GlobalData.stats.bufferSendBytes += static_cast<int64>(length)
              this.ioIPCPort.reply(request, ret)
            }
            catch (error) {
              logger.error(`loader write error, ${error}, taskId: ${this.taskId}`)
              this.ioIPCPort.reply(request, errorType.DATA_INVALID)
            }

            break
          }

          case 'seek': {
            const pos = request.params.pos
            const ioloaderOptions = request.params.ioloaderOptions

            assert(pos >= 0)

            try {
              const ret = await source.seek(pos, ioloaderOptions)
              if (ret < 0) {
                logger.error(`custom loader seek error, ${ret}, taskId: ${this.taskId}`)
                this.ioIPCPort.reply(request, null, ret)
                break
              }
              this.ioIPCPort.reply(request, ret)
            }
            catch (error) {
              logger.error(`loader seek error, ${error}, taskId: ${this.taskId}`)
              this.ioIPCPort.reply(request, null, error)
            }
            break
          }

          case 'size': {
            this.ioIPCPort.reply(request, await source.size())
            break
          }
        }
      })
    }
    else {
      logger.fatal('invalid source')
    }

    if (ret < 0) {
      logger.fatal(`register io task failed, ret: ${ret}, taskId: ${this.taskId}`)
    }

    if (this.isDash() || this.isHls()) {
      flags |= IOFlags.SLICE
    }

    const formatOptions: Data = object.extend({}, options.formatOptions || {})
    if (this.closedCaptions) {
      formatOptions.collectClosedCaptions = true
    }
    if (this.options.delegateDocumentSubtitles) {
      formatOptions.preserveSubtitleDocuments = true
    }

    if (defined(ENABLE_PROTOCOL_DASH) && this.isDash()
      || defined(ENABLE_PROTOCOL_HLS) && this.isHls()
    ) {
      await AVPlayer.IOThread.open(this.taskId)
      const hasAudio = await AVPlayer.IOThread.hasAudio(this.taskId)
      const hasVideo = await AVPlayer.IOThread.hasVideo(this.taskId)
      if (hasAudio && hasVideo) {
        // dash 因为音视频各自独立，因此这里注册两个解封装任务
        this.subTaskId = generateUUID()
        await AVPlayer.DemuxerThread.registerTask
          .transfer(this.ioloader2DemuxerChannel.port2, this.controller.getDemuxerControlPort())
          .invoke({
            taskId: this.taskId,
            leftPort: this.ioloader2DemuxerChannel.port2,
            controlPort: this.controller.getDemuxerControlPort(),
            format: Ext2Format[this.ext],
            stats: addressof(this.GlobalData.stats),
            isLive: this.isLive_,
            flags,
            ioloaderOptions: {
              mediaType: AVMediaType.AVMEDIA_TYPE_AUDIO
            },
            formatOptions,
            avpacketList: addressof(this.GlobalData.avpacketList),
            avpacketListMutex: addressof(this.GlobalData.avpacketListMutex)
          })
        await AVPlayer.DemuxerThread.registerTask({
          taskId: this.subTaskId,
          mainTaskId: this.taskId,
          flags,
          format: Ext2Format[this.ext],
          stats: addressof(this.GlobalData.stats),
          isLive: this.isLive_,
          ioloaderOptions: {
            mediaType: AVMediaType.AVMEDIA_TYPE_VIDEO
          },
          formatOptions,
          avpacketList: addressof(this.GlobalData.avpacketList),
          avpacketListMutex: addressof(this.GlobalData.avpacketListMutex)
        })
      }
      else if (hasAudio || hasVideo) {
        // dash 只有一个媒体类型
        await AVPlayer.DemuxerThread.registerTask
          .transfer(this.ioloader2DemuxerChannel.port2, this.controller.getDemuxerControlPort())
          .invoke({
            taskId: this.taskId,
            leftPort: this.ioloader2DemuxerChannel.port2,
            controlPort: this.controller.getDemuxerControlPort(),
            format: Ext2Format[this.ext],
            stats: addressof(this.GlobalData.stats),
            isLive: this.isLive_,
            flags,
            ioloaderOptions: {
              mediaType: hasAudio ? AVMediaType.AVMEDIA_TYPE_AUDIO : AVMediaType.AVMEDIA_TYPE_VIDEO
            },
            formatOptions,
            avpacketList: addressof(this.GlobalData.avpacketList),
            avpacketListMutex: addressof(this.GlobalData.avpacketListMutex)
          })
      }
    }
    else {
      if (defined(ENABLE_PROTOCOL_RTSP) && this.ext === 'rtsp'
        || defined(ENABLE_PROTOCOL_RTMP) && this.ext === 'rtmp'
      ) {
        formatOptions.uri = options.uri || (source as string).replace(/^\S+:\/\//, this.ext + '://')
      }
      await AVPlayer.DemuxerThread.registerTask
        .transfer(this.ioloader2DemuxerChannel.port2, this.controller.getDemuxerControlPort())
        .invoke({
          taskId: this.taskId,
          leftPort: this.ioloader2DemuxerChannel.port2,
          controlPort: this.controller.getDemuxerControlPort(),
          format: Ext2Format[this.ext],
          formatOptions,
          stats: addressof(this.GlobalData.stats),
          isLive: this.isLive_,
          flags,
          avpacketList: addressof(this.GlobalData.avpacketList),
          avpacketListMutex: addressof(this.GlobalData.avpacketListMutex)
        })
    }

    this.subtitleFlags = flags

    this.fire(eventType.PROGRESS, [AVPlayerProgress.OPEN_FILE])

    let maxProbeDuration = 3000
    if (options.maxProbeDuration) {
      maxProbeDuration = Math.floor(options.maxProbeDuration * 1000)
    }

    ret = await AVPlayer.DemuxerThread.openStream(this.taskId, maxProbeDuration)
    if (ret < 0) {
      logger.fatal(`open stream failed, ret: ${ret}, taskId: ${this.taskId}`)
    }

    this.fire(eventType.PROGRESS, [AVPlayerProgress.ANALYZE_FILE, this.ext])

    let formatContext = await AVPlayer.DemuxerThread.analyzeStreams(this.taskId)
    if (is.number(formatContext)) {
      logger.fatal(`analyze stream failed, ret: ${formatContext}`)
      return
    }
    else if (!formatContext.streams.length) {
      logger.fatal('not found any stream')
    }

    this.addSubtitleStreams(formatContext.streams, this.taskId)
    if ((defined(ENABLE_PROTOCOL_DASH) || defined(ENABLE_PROTOCOL_HLS)) && this.subTaskId) {
      ret = await AVPlayer.DemuxerThread.openStream(this.subTaskId, maxProbeDuration)
      if (ret < 0) {
        logger.fatal(`open stream failed, ret: ${ret}, taskId: ${this.subTaskId}`)
      }
      const subFormatContext = await AVPlayer.DemuxerThread.analyzeStreams(this.subTaskId)
      if (is.number(subFormatContext)) {
        logger.fatal(`analyze stream failed, ret: ${subFormatContext}`)
        return
      }
      else if (!subFormatContext.streams.length) {
        logger.fatal('not found any stream')
      }
      this.addSubtitleStreams(subFormatContext.streams, this.subTaskId)
      formatContext.streams = formatContext.streams.concat(subFormatContext.streams)
    }

    this.formatContext = formatContext
    this.discoverClosedCaptions(formatContext.streams)
    if (defined(ENABLE_SUBTITLE_RENDER) && (this.isHls() || this.isDash())) {
      const manifest = await AVPlayer.IOThread.getSubtitleList(this.taskId)
      if (this.closedCaptions && 'captions' in manifest && manifest.captions) {
        const video = formatContext.streams.find((stream) => stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO)
        if (video) {
          for (const { id, language, title } of manifest.captions) {
            const analog = id.startsWith('CC')
            this.closedCaptions.declare({ source: video.id, language, title,
              format: analog ? 'cea608' : 'cea708', number: Number(id.slice(analog ? 2 : 7)) })
          }
        }
      }
      const renditions: SubtitleSource[] = manifest.list.map((entry, index) => ({
        id: 0x40000000 + index, kind: 'rendition', index, language: entry.lang, title: entry.codec
      }))
      this.subtitleSources.push(...renditions)
      const initial = renditions[manifest.selectedIndex]
      if (initial && !this.isMediaStreamMode()) {
        try {
          await this.openSubtitleRendition(initial)
          this.subtitleTaskId = initial.taskId
        }
        catch {
          logger.warn('Initial subtitle rendition unavailable')
        }
      }
    }

    if (options.externalSubtitles) {
      for (let i = 0; i < options.externalSubtitles.length; i++) {
        await this.loadExternalSubtitle(options.externalSubtitles[i])
      }
    }

    formatContext.streams.forEach((stream) => {
      if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
        this.GlobalData.stats.audiocodec = getAudioCodec(stream.codecpar)
      }
      else if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO
        && !(stream.disposition & AVDisposition.ATTACHED_PIC)
      ) {
        this.GlobalData.stats.videocodec = getVideoCodec(stream.codecpar)
      }
    })

    if (defined(ENABLE_PROTOCOL_DASH) || defined(ENABLE_PROTOCOL_HLS)) {
      // m3u8 和 dash 的 duration 来自于协议本身
      if (this.isHls() || this.isDash()) {
        const duration: double = (await AVPlayer.IOThread.getDuration(this.taskId)) * 1000
        if (duration > 0) {
          for (let i = 0; i < this.formatContext.streams.length; i++) {
            this.formatContext.streams[i].duration = avRescaleQ(
              static_cast<int64>(duration),
              AV_MILLI_TIME_BASE_Q,
              this.formatContext.streams[i].timeBase
            )
          }
        }
      }
    }

    if (this.isLive_ && this.options.enableJitterBuffer) {
      const min = Math.max(
        this.source instanceof CustomIOLoader
          ? this.source.minBuffer
          : await AVPlayer.IOThread.getMinBuffer(this.taskId),
        this.options.jitterBufferMin
      )
      let max = this.options.jitterBufferMax
      if (max <= min) {
        max = min + ((this.isHls() || this.isDash()) ? min : 1)
      }
      this.jitterBufferController = new JitterBufferController({
        stats: addressof(this.GlobalData.stats),
        jitterBuffer: addressof(this.GlobalData.stats.jitterBuffer),
        lowLatencyStart: !(this.isHls() || this.isDash()),
        lowLatency: this.options.lowLatency,
        useMse: this.useMSE,
        max,
        min,
        observer: {
          onCroppingBuffer: (max) => {
            logger.debug(`cropping buffer by jitter buffer, max: ${max}, taskId: ${this.taskId}`)
            AVPlayer.DemuxerThread?.croppingAVPacketQueue(this.taskId, static_cast<int64>(max))
          },
          onSetPlayRate: (rate) => {
            logger.debug(`set play rate by jitter buffer, rate: ${rate}, taskId: ${this.taskId}`)
            if (defined(ENABLE_MSE) && this.useMSE) {
              AVPlayer.MSEThread.setPlayRate(this.taskId, rate)
              if (this.video) {
                this.video.playbackRate = rate
              }
              else if (this.audio) {
                this.audio.playbackRate = rate
              }
            }
            else {
              if (this.audioDecoder2AudioRenderChannel) {
                AVPlayer.AudioRenderThread.setPlayTempo(this.taskId, rate)
              }
              if (this.videoDecoder2VideoRenderChannel) {
                this.VideoRenderThread.setPlayRate(this.taskId, rate)
              }
            }
          }
        }
      })
    }

    logger.info(`taskId: ${this.taskId}\nAVPlayer version ${defined(VERSION)} Copyright (c) 2024-present the libmedia developers\n` + dump([formatContext], [{
      from: is.string(source) ? source : source.name,
      tag: 'Input',
      isLive: this.isLive_
    }]))

    if (!this.isLive_) {
      let start = NOPTS_VALUE_BIGINT
      formatContext.streams.forEach((stream) => {
        if (stream.startTime !== NOPTS_VALUE_BIGINT) {
          const s = avRescaleQ(stream.startTime, stream.timeBase, AV_MILLI_TIME_BASE_Q)
          if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO
            || stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO
          ) {
            if (s < start || start === -1n) {
              start = s
            }
          }
        }
      })
      // 一些文件会裁剪内容导致前面的 pts 为负数，我们需要从 0 开始播放
      if (start < 0n && start !== NOPTS_VALUE_BIGINT) {
        await this.seek(0n)
      }
      else if (start > 0 && this.isHls()) {
        await AVPlayer.IOThread.setStart(this.taskId, static_cast<float>(start) / 1000)
      }
    }

    this.changingStreamPending.length = 0

    this.status = AVPlayerStatus.LOADED

    this.fire(eventType.LOADED)
  }

  private async playUseMSE(options: AVPlayerPlayOptions, requestedAudio?: AVStreamInterface) {
    if (defined(ENABLE_MSE)) {
      await AVPlayer.startMSEPipeline(this.options.enableWorker)

      const videoStream = this.findBestStream(this.formatContext.streams, AVMediaType.AVMEDIA_TYPE_VIDEO, true)
      const audioStream = requestedAudio || this.findBestStream(this.formatContext.streams, AVMediaType.AVMEDIA_TYPE_AUDIO, true)

      let hasVideo = false

      let drmSystemKey = ''
      let drmConfig: MediaKeySystemConfiguration[] = []

      const checkDrm = async (stream: AVStreamInterface) => {
        const sideData = getSideData(
          addressof(stream.codecpar.codedSideData),
          addressof(stream.codecpar.nbCodedSideData),
          AVPacketSideDataType.AV_PKT_DATA_ENCRYPTION_INIT_INFO
        )
        let infos: EncryptionInitInfo[]
        if (sideData) {
          infos = encryptionSideData2InitInfo(mapUint8Array(sideData.data, sideData.size))
        }
        else if (this.isDash()) {
          const protection = await AVPlayer.IOThread.getCurrentProtection(this.taskId, stream.codecpar.codecType)
          if (protection) {
            infos = [{
              systemId: protection.systemId,
              keyIds: [protection.kid],
              data: new Uint8Array(0)
            }]
            const buffer = encryptionInitInfo2SideData(infos)
            const sideData = avMalloc(buffer.length)
            memcpyFromUint8Array(sideData, buffer.length, buffer)
            addSideData(
              addressof(stream.codecpar.codedSideData),
              addressof(stream.codecpar.nbCodedSideData),
              AVPacketSideDataType.AV_PKT_DATA_ENCRYPTION_INIT_INFO,
              sideData,
              buffer.length
            )
          }
        }
        const encryption = stream.metadata[AVStreamMetadataKey.ENCRYPTION] as AVStreamMetadataEncryption
        if (infos && encryption) {
          for (let i = 0; i < infos.length; i++) {
            const key = getKeySystemFromSystemId(infos[i].systemId)
            if (drmSystemKey && drmSystemKey !== key) {
              continue
            }
            if (key) {
              try {
                const config: MediaKeySystemConfiguration[] = [{
                  initDataTypes: ['keyids', 'cenc']
                }]
                if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
                  config[0].videoCapabilities = [{
                    contentType: getMseVideoType(stream.codecpar)?.mime || getVideoMimeType(stream.codecpar),
                    encryptionScheme: digital2Tag(encryption.schemeType),
                    robustness: this.options.drmSystemOptions?.videoRobustness
                  }]
                }
                else if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
                  config[0].audioCapabilities = [{
                    contentType: getAudioMimeType(stream.codecpar),
                    robustness: this.options.drmSystemOptions?.audioRobustness
                  }]
                }
                await navigator.requestMediaKeySystemAccess(key, config)
                return {
                  key,
                  config
                }
              }
              catch (e) {
                logger.warn(`drm system ${key} error ${e}`)
              }
            }
          }
          if (drmSystemKey) {
            logger.fatal('audio and video has different drm system key')
          }
        }
      }

      // 注册一个 mse 处理任务
      await AVPlayer.MSEThread.registerTask.transfer(this.controller.getMuxerControlPort())
        .invoke({
          taskId: this.taskId,
          stats: addressof(this.GlobalData.stats),
          controlPort: this.controller.getMuxerControlPort(),
          isLive: this.isLive_,
          avpacketList: addressof(this.GlobalData.avpacketList),
          avpacketListMutex: addressof(this.GlobalData.avpacketListMutex),
          enableJitterBuffer: !!this.jitterBufferController
        }, this.seekedTimestamp >= 0n ? this.seekedTimestamp : NOPTS_VALUE_BIGINT)

      if (videoStream && options.video) {
        this.fire(eventType.PROGRESS, [AVPlayerProgress.LOAD_VIDEO_DECODER, videoStream])
        hasVideo = true
        this.selectedVideoStream = videoStream
        this.videoEnded = false
        this.demuxer2VideoDecoderChannel = createMessageChannel(this.options.enableWorker)

        const result = await checkDrm(videoStream)
        if (result) {
          drmSystemKey = result.key
          drmConfig.push(...result.config)
        }

        await AVPlayer.DemuxerThread.connectStreamTask
          .transfer(this.demuxer2VideoDecoderChannel.port1)
          .invoke(this.subTaskId || this.taskId, videoStream.index, this.demuxer2VideoDecoderChannel.port1)
        await AVPlayer.MSEThread.addStream.transfer(this.demuxer2VideoDecoderChannel.port2)
          .invoke(
            this.taskId,
            videoStream.index,
            serializeAVCodecParameters(videoStream.codecpar),
            videoStream.timeBase,
            videoStream.metadata,
            videoStream.startTime,
            this.demuxer2VideoDecoderChannel.port2
          )
      }
      if (audioStream && options.audio) {
        this.fire(eventType.PROGRESS, [AVPlayerProgress.LOAD_AUDIO_DECODER, audioStream])
        this.selectedAudioStream = audioStream
        this.audioEnded = false
        this.demuxer2AudioDecoderChannel = createMessageChannel(this.options.enableWorker)

        const result = await checkDrm(audioStream)
        if (result) {
          drmSystemKey = result.key
          drmConfig.push(...result.config)
        }

        await AVPlayer.DemuxerThread.connectStreamTask
          .transfer(this.demuxer2AudioDecoderChannel.port1)
          .invoke(this.taskId, audioStream.index, this.demuxer2AudioDecoderChannel.port1)
        await AVPlayer.MSEThread.addStream.transfer(this.demuxer2AudioDecoderChannel.port2)
          .invoke(
            this.taskId,
            audioStream.index,
            serializeAVCodecParameters(audioStream.codecpar),
            audioStream.timeBase,
            audioStream.metadata,
            audioStream.startTime,
            this.demuxer2AudioDecoderChannel.port2
          )
      }

      if (hasVideo) {
        this.createVideo()
      }
      else {
        this.createAudio()
      }

      if (drmSystemKey) {
        const mediaKeySystemAccess = await navigator.requestMediaKeySystemAccess(drmSystemKey, drmConfig)
        const mediaKeys = await mediaKeySystemAccess.createMediaKeys()
        if (this.options.drmSystemOptions?.certificate) {
          await mediaKeys.setServerCertificate(this.options.drmSystemOptions.certificate).catch((error) => {
            logger.error(`setServerCertificate failed, ${error}`)
          })
        }
        await (this.video || this.audio).setMediaKeys(mediaKeys)
        this.drmSystemKey = drmSystemKey as DRMType
      }

      AVPlayer.MSEThread.setPlayRate(this.taskId, this.playRate)

      const mediaSource = await AVPlayer.MSEThread.getMediaSource(this.taskId)

      if (mediaSource) {
        this.detachMediaSource = attachMediaSource(
          this.video || this.audio, mediaSource,
          await AVPlayer.MSEThread.isManagedMediaSource(this.taskId), this.nativeHlsUrl
        )
        this.handleTimeupdate(this.video || this.audio)
      }
      // 没有音频设置 mute
      if (this.video && !this.selectedAudioStream) {
        this.video.muted = true
      }
      (this.video || this.audio).playbackRate = this.playRate
      this.setVolume(this.volume, true)
    }
  }

  private async playUseDecoder(options: AVPlayerPlayOptions, requestedAudio?: AVStreamInterface) {
    const hints = navigator as Navigator & { deviceMemory?: number, userAgentData?: { mobile?: boolean, platform?: string } }
    const limitVideoFrames = cheapConfig.hasMobileWebKitFeatures(hints, globalThis) || (hints.deviceMemory > 0 && hints.deviceMemory <= 4)
      || hints.userAgentData?.platform === 'Android' || hints.userAgentData?.mobile === true

    let audioStartTime: int64 = 0n
    let videoStartTime: int64 = 0n

    let videoStream = this.findBestStream(this.formatContext.streams, AVMediaType.AVMEDIA_TYPE_VIDEO)
    let audioStream = requestedAudio || this.findBestStream(this.formatContext.streams, AVMediaType.AVMEDIA_TYPE_AUDIO)

    if (!videoStream && !audioStream) {
      logger.fatal('not has any stream to play')
    }

    if (videoStream && !this.isCodecIdSupported(videoStream.codecpar.codecId, AVMediaType.AVMEDIA_TYPE_VIDEO)) {
      videoStream = null
      logger.warn('video codec not support')
    }
    if (audioStream && !this.isCodecIdSupported(audioStream.codecpar.codecId, AVMediaType.AVMEDIA_TYPE_AUDIO)) {
      audioStream = null
      logger.warn('audio codec not support')
    }
    if (!audioStream && !videoStream) {
      logger.fatal('not has any supported stream to play')
    }

    if (videoStream && options.video) {
      this.fire(eventType.PROGRESS, [AVPlayerProgress.LOAD_VIDEO_DECODER, videoStream])
      this.selectedVideoStream = videoStream

      await AVPlayer.startVideoRenderPipeline(this.options.enableWorker)
      await this.createVideoDecoderThread(this.options.enableWorker)

      videoStartTime = avRescaleQ(videoStream.startTime, videoStream.timeBase, AV_MILLI_TIME_BASE_Q)

      this.demuxer2VideoDecoderChannel = createMessageChannel(this.options.enableWorker)
      this.videoDecoder2VideoRenderChannel = createMessageChannel(this.options.enableWorker)

      const resource = await this.getStreamDecoderResource(videoStream)

      // 注册一个视频解码任务
      await this.VideoDecoderThread.registerTask
        .transfer(this.demuxer2VideoDecoderChannel.port2, this.videoDecoder2VideoRenderChannel.port1)
        .invoke({
          taskId: this.taskId,
          resource,
          leftPort: this.demuxer2VideoDecoderChannel.port2,
          rightPort: this.videoDecoder2VideoRenderChannel.port1,
          stats: addressof(this.GlobalData.stats),
          enableHardware: this.options.enableHardware
            && this.options.enableWebCodecs
            && !(videoStream.disposition & AVDisposition.ATTACHED_PIC),
          avpacketList: addressof(this.GlobalData.avpacketList),
          avpacketListMutex: addressof(this.GlobalData.avpacketListMutex),
          avframeList: addressof(this.GlobalData.avframeList),
          avframeListMutex: addressof(this.GlobalData.avframeListMutex),
          preferWebCodecs: (!hasAlphaChannel(videoStream.codecpar)
              || videoStream.codecpar.codecId === AVCodecID.AV_CODEC_ID_VP8
              || videoStream.codecpar.codecId === AVCodecID.AV_CODEC_ID_VP9
              || videoStream.codecpar.codecId === AVCodecID.AV_CODEC_ID_AV1
          )
            && !!this.options.enableWebCodecs
            && !(videoStream.disposition & AVDisposition.ATTACHED_PIC),
          preferLatency: this.isLive(),
          limitVideoFrames,
          keepAlpha: true
        })

      let ret = await this.VideoDecoderThread.open(this.taskId, serializeAVCodecParameters(videoStream.codecpar))
      if (ret < 0) {
        logger.fatal(`cannot open video ${dumpUtils.dumpCodecName(videoStream.codecpar.codecType, videoStream.codecpar.codecId)} decoder`)
      }

      await AVPlayer.DemuxerThread.connectStreamTask
        .transfer(this.demuxer2VideoDecoderChannel.port1)
        .invoke(this.subTaskId || this.taskId, videoStream.index, this.demuxer2VideoDecoderChannel.port1)

      this.VideoDecoderThread.setPlayRate(this.taskId, this.playRate)
    }
    if (audioStream && options.audio) {
      this.fire(eventType.PROGRESS, [AVPlayerProgress.LOAD_AUDIO_DECODER, audioStream])
      this.selectedAudioStream = audioStream
      await AVPlayer.startAudioPipeline(this.options.enableWorker)

      if (AVPlayer.audioContext.state === 'suspended'
        // @ts-ignore
        || AVPlayer.audioContext.state === 'interrupted'
      ) {
        await Promise.race([
          AVPlayer.audioContext.resume(),
          new Sleep(0.1)
        ])
      }

      audioStartTime = avRescaleQ(audioStream.startTime, audioStream.timeBase, AV_MILLI_TIME_BASE_Q)

      this.demuxer2AudioDecoderChannel = createMessageChannel(this.options.enableWorker)
      this.audioDecoder2AudioRenderChannel = createMessageChannel(this.options.enableWorker)

      const resource = await this.getStreamDecoderResource(audioStream)

      // 注册一个音频解码任务
      await AVPlayer.AudioDecoderThread.registerTask
        .transfer(this.demuxer2AudioDecoderChannel.port2, this.audioDecoder2AudioRenderChannel.port1)
        .invoke({
          taskId: this.taskId,
          resource,
          leftPort: this.demuxer2AudioDecoderChannel.port2,
          rightPort: this.audioDecoder2AudioRenderChannel.port1,
          stats: addressof(this.GlobalData.stats),
          avpacketList: addressof(this.GlobalData.avpacketList),
          avpacketListMutex: addressof(this.GlobalData.avpacketListMutex),
          avframeList: addressof(this.GlobalData.avframeList),
          avframeListMutex: addressof(this.GlobalData.avframeListMutex)
        })

      let ret = await AVPlayer.AudioDecoderThread.open(this.taskId, serializeAVCodecParameters(audioStream.codecpar))
      if (ret < 0) {
        logger.fatal(`cannot open audio ${dumpUtils.dumpCodecName(audioStream.codecpar.codecType, audioStream.codecpar.codecId)} decoder`)
      }

      await AVPlayer.DemuxerThread.connectStreamTask
        .transfer(this.demuxer2AudioDecoderChannel.port1)
        .invoke(this.taskId, audioStream.index, this.demuxer2AudioDecoderChannel.port1)

      const audioStreams = this.formatContext.streams.filter((stream) => {
        return stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO
      })
      if (audioStreams.length > 1) {
        for (let i = 0; i < audioStreams.length; i++) {
          if (audioStreams[i] !== audioStream) {
            await AVPlayer.DemuxerThread.addPendingStream(this.taskId, audioStreams[i].index)
          }
        }
      }
    }

    if (this.videoDecoder2VideoRenderChannel) {
      let canvas: OffscreenCanvas | HTMLCanvasElement | WritableStream<VideoFrame>
      if (this.isMediaStreamMode()) {
        if (support.trackGenerator) {
          const track = new MediaStreamTrackGenerator({ kind: 'video' })
          canvas = track.writable
          const stream = this.options.container as MediaStream
          const removeTrack = stream.getVideoTracks()[0]
          if (removeTrack) {
            stream.removeTrack(removeTrack)
          }
          stream.addTrack(track)
        }
        else {
          this.canvas = this.createCanvas()
          this.canvas.width = videoStream.codecpar.width
          this.canvas.height = videoStream.codecpar.height
          canvas = (supportOffscreenCanvas()
            && (cheapConfig.USE_THREADS
                && defined(ENABLE_THREADS)
              || support.worker
                && this.options.enableWorker
            )
          )
            ? this.canvas.transferControlToOffscreen()
            : this.canvas

          const captureStream = this.canvas.captureStream()
          const stream = this.options.container as MediaStream
          const removeTrack = stream.getVideoTracks()[0]
          if (removeTrack) {
            stream.removeTrack(removeTrack)
          }
          stream.addTrack(captureStream.getVideoTracks()[0])
        }
      }
      else {
        this.canvas = this.createCanvas()
        this.canvas.width = (this.options.container as HTMLDivElement).offsetWidth * devicePixelRatio
        this.canvas.height = (this.options.container as HTMLDivElement).offsetHeight * devicePixelRatio
        ;(this.options.container as HTMLDivElement).appendChild(this.canvas)
        canvas = (supportOffscreenCanvas()
          && (cheapConfig.USE_THREADS
              && defined(ENABLE_THREADS)
            || support.worker
              && this.options.enableWorker
          )
        )
          ? this.canvas.transferControlToOffscreen()
          : this.canvas
      }

      // 处理旋转
      if (videoStream.metadata[AVStreamMetadataKey.MATRIX] && !this.useMSE) {
        this.renderRotate = -(Math.atan2(videoStream.metadata[AVStreamMetadataKey.MATRIX][3], videoStream.metadata[AVStreamMetadataKey.MATRIX][0]) * (180 / Math.PI))
      }

      // 注册一个视频渲染任务
      await this.VideoRenderThread.registerTask
        .transfer(
          this.videoDecoder2VideoRenderChannel.port2,
          this.controller.getVideoRenderControlPort(),
          canvas as OffscreenCanvas
        )
        .invoke({
          taskId: this.taskId,
          isLive: this.isLive_,
          leftPort: this.videoDecoder2VideoRenderChannel.port2,
          controlPort: this.controller.getVideoRenderControlPort(),
          canvas,
          limitVideoFrames,
          renderMode: this.renderMode,
          renderRotate: this.renderRotate,
          flipHorizontal: this.flipHorizontal,
          flipVertical: this.flipVertical,
          viewportWidth: this.isMediaStreamMode() ? videoStream.codecpar.width : (this.options.container as HTMLDivElement).offsetWidth,
          viewportHeight: this.isMediaStreamMode() ? videoStream.codecpar.height : (this.options.container as HTMLDivElement).offsetHeight,
          devicePixelRatio: this.isMediaStreamMode() ? 1 : devicePixelRatio,
          stats: addressof(this.GlobalData.stats),
          enableWebGPU: this.options.enableWebGPU,
          startPTS: this.isLive_
            ? avRescaleQ(videoStream.startTime < 1000n ? 0n : videoStream.startTime, videoStream.timeBase, AV_MILLI_TIME_BASE_Q)
            : this.getMinStartPTS(),
          avframeList: addressof(this.GlobalData.avframeList),
          avframeListMutex: addressof(this.GlobalData.avframeListMutex),
          enableJitterBuffer: !!this.jitterBufferController && !this.audioDecoder2AudioRenderChannel,
          sar: avQ2D(videoStream.codecpar.sampleAspectRatio),
          enableHDR: AVPlayer.canUseHDRRender,
          outputHDRCanvasColorSpace: AVPlayer.outputHDRCanvasColorSpace
        })

      this.videoEnded = false
      this.VideoRenderThread.setPlayRate(this.taskId, this.playRate)
    }
    if (this.audioDecoder2AudioRenderChannel) {

      this.audioRender2AudioWorkletChannel = new MessageChannel()

      if (this.isMediaStreamMode()) {
        this.playChannels = 2
      }
      else {
        const channels = this.formatContext.streams
          .filter((stream) => stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO)
          .map((stream) => stream.codecpar.chLayout.nbChannels)
        this.playChannels = configureAudioDestination(AVPlayer.audioContext.destination, channels)
      }

      let resamplerResource = await this.getResource('resampler')
      let stretchpitcherResource = await this.getResource('stretchpitcher')

      if (!resamplerResource) {
        logger.fatal('resampler not found')
      }
      if (!stretchpitcherResource) {
        logger.fatal('stretch pitcher not found')
      }

      const trackOutputClock = !!this.options.enableAudioOutputClock
      const outputClock = trackOutputClock ? new RenderedAudioClock() : null
      this.outputClock = outputClock
      // 注册一个音频渲染任务
      await AVPlayer.AudioRenderThread.registerTask
        .transfer(
          this.audioDecoder2AudioRenderChannel.port2,
          this.audioRender2AudioWorkletChannel.port1,
          this.controller.getAudioRenderControlPort()
        )
        .invoke({
          taskId: this.taskId,
          isLive: this.isLive_,
          leftPort: this.audioDecoder2AudioRenderChannel.port2,
          rightPort: this.audioRender2AudioWorkletChannel.port1,
          controlPort: this.controller.getAudioRenderControlPort(),
          playFormat: AVSampleFormat.AV_SAMPLE_FMT_FLTP,
          playSampleRate: AVPlayer.audioContext.sampleRate,
          playChannels: this.playChannels,
          resamplerResource,
          stretchpitcherResource,
          stats: addressof(this.GlobalData.stats),
          startPTS: this.isLive_
            ? avRescaleQ(audioStream.startTime < 1000n ? 0n : audioStream.startTime, audioStream.timeBase, AV_MILLI_TIME_BASE_Q)
            : this.getMinStartPTS(),
          avframeList: addressof(this.GlobalData.avframeList),
          avframeListMutex: addressof(this.GlobalData.avframeListMutex),
          enableJitterBuffer: !!this.jitterBufferController,
          audioMasterForce: options.audioMasterForce,
          trackOutputClock,
          centerMixLevel: this.centerMixLevel
        })

      // 创建一个音频源节点
      let AudioSource: typeof AudioSourceWorkletNode | typeof AudioSourceBufferNode
      if (support.audioWorklet && this.options.enableAudioWorklet) {
        AudioSource = AudioSourceWorkletNode
      }
      else {
        AudioSource = AudioSourceBufferNode
      }
      this.audioSourceNode = new AudioSource(
        AVPlayer.audioContext,
        {
          onEnded: () => {
            this.onAudioEnded()
          },
          onFirstRendered: () => {
            this.onFirstAudioRendered()
          },
          onStutter: () => {
            this.onAudioStutter()
          },
          onOutputClock: (span) => {
            outputClock?.add(span, AVPlayer.audioContext.outputLatency || 0)
          }
        },
        {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [this.playChannels],
          isMainWorker: !!AVPlayer.AudioPipelineProxy
        }
      )

      await this.audioSourceNode.request('init', {
        heapInitial: cheapConfig.HEAP_INITIAL,
        heapMaximum: cheapConfig.HEAP_MAXIMUM,
        memory: defined(ENABLE_THREADS)
          && cheapConfig.USE_THREADS
          && (!browser.safari || browser.checkVersion(browser.version, '16.1', true))
          && (!os.ios || browser.checkVersion(os.version, '16.1', true))
          ? Memory
          : null,
        bufferLength: this.options.audioWorkletBufferLength,
        trackOutputClock
      })

      AVPlayer.AudioRenderThread.setPlayTempo(this.taskId, this.playRate)

      this.gainNode = AVPlayer.audioContext.createGain()
      this.audioSourceNode.connect(this.gainNode)

      if (this.isMediaStreamMode()) {
        const destination = AVPlayer.audioContext.createMediaStreamDestination()
        this.gainNode.connect(destination)
        const stream = this.options.container as MediaStream
        const removeTrack = stream.getAudioTracks()[0]
        if (removeTrack) {
          stream.removeTrack(removeTrack)
        }
        stream.addTrack(destination.stream.getAudioTracks()[0])
      }
      else {
        this.gainNode.connect(AVPlayer.audioContext.destination)
      }

      this.setVolume(this.volume)

      this.audioEnded = false
    }
    if (this.audioDecoder2AudioRenderChannel) {
      this.controller.setTimeUpdateListenType(AVMediaType.AVMEDIA_TYPE_AUDIO)
    }
    else if (this.videoDecoder2VideoRenderChannel) {
      this.controller.setTimeUpdateListenType(AVMediaType.AVMEDIA_TYPE_VIDEO)
    }

    // 开始时间戳超过 10 秒不对齐就不再同步音视频了
    // 这种情况下可视为音频和视频本身就是独立的，各自播放
    if (this.videoDecoder2VideoRenderChannel
      && this.audioDecoder2AudioRenderChannel
      && bigint.abs(videoStartTime - audioStartTime) > 10000n
    ) {
      this.controller.setEnableAudioVideoSync(false)
    }
  }

  /**
   * 播放
   * 
   * @param options 
   * @returns 
   */
  public async play(options: AVPlayerPlayOptions = {
    audio: true,
    video: true,
    subtitle: true
  }) {

    logger.info(`call play, options: ${JSON.stringify(options)}, status: ${this.status} taskId: ${this.taskId}`)

    if (this.status === AVPlayerStatus.PLAYED) {
      logger.warn('ignored call play because of player status is played')
      return
    }
    else if (this.status === AVPlayerStatus.ENDED) {
      if (this.isLive()) {
        logger.warn('ignored call play because of player status is ended with live mode')
        return
      }
      logger.info('replay to 0n because of player status is ended')
      let ret = await this.replayTo(0n)
      if (ret < 0) {
        logger.fatal('Could not replay the source')
      }
      this.status = AVPlayerStatus.PLAYED
      this.fire(eventType.PLAYED)
      return
    }
    else if (this.status !== AVPlayerStatus.LOADED && this.status !== AVPlayerStatus.PAUSED) {
      logger.fatal('player status is not loaded, please call load method first')
    }

    if (!options.audio && !options.video) {
      logger.warn(`video and audio must play one, ignore options, we will try to play video and audio, taskId: ${this.taskId}`)
      options.audio = true
      options.video = true
    }

    const promises = []

    if (this.status === AVPlayerStatus.PAUSED) {
      if (defined(ENABLE_MSE) && this.useMSE) {
        promises.push(AVPlayer.MSEThread.unpause(this.taskId))
        if (this.audio) {
          this.audio.play()
        }
        else if (this.video) {
          this.video.play()
        }
      }
      else {
        // 逐帧播放之后视频与音频相差可能过大，这里同步一下
        if (this.selectedAudioStream && this.selectedVideoStream && (this.GlobalData.stats.videoCurrentTime - this.GlobalData.stats.audioCurrentTime > 400n)) {
          await AVPlayer.AudioRenderThread.syncSeekTime(this.taskId, this.GlobalData.stats.videoCurrentTime)
        }
        if (this.audioSourceNode) {
          promises.push(this.audioSourceNode.request('unpause'))
          promises.push(AVPlayer.AudioRenderThread.unpause(this.taskId))
        }
        if (this.videoDecoder2VideoRenderChannel) {
          promises.push(this.VideoRenderThread.unpause(this.taskId))
        }
      }
      return Promise.all(promises).then(() => {
        this.status = AVPlayerStatus.PLAYED
        this.fire(eventType.PLAYED)
        if (this.jitterBufferController) {
          this.jitterBufferController.start()
        }
        if (defined(ENABLE_SUBTITLE_RENDER)) {
          this.startSubtitles()
        }
      })
    }

    const requestedAudio = selectInitialAudioTrack(
      this.formatContext.streams, options.audio ? options.audioStreamId : undefined,
      (stream) => stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO
    )
    this.status = AVPlayerStatus.PLAYING
    this.fire(eventType.PLAYING)

    this.useMSE = await this.checkUseMSE(options, requestedAudio)

    this.audioEnded = true
    this.videoEnded = true

    if (defined(ENABLE_MSE) && this.useMSE) {
      await this.playUseMSE(options, requestedAudio)
    }
    else {
      await this.playUseDecoder(options, requestedAudio)
    }

    if (defined(ENABLE_SUBTITLE_RENDER) && !this.isMediaStreamMode()) {
      const candidates = this.formatContext.streams.filter((stream) => stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_SUBTITLE
        && this.isCodecIdSupported(stream.codecpar.codecId, AVMediaType.AVMEDIA_TYPE_SUBTITLE))
      const initial = options.subtitleStreamId ?? (options.subtitle
        ? this.findBestStream(candidates, AVMediaType.AVMEDIA_TYPE_SUBTITLE)?.id : undefined)
      if (initial != null && initial >= 0) {
        await this.selectSubtitle(initial)
      }
      if (options.secondarySubtitleStreamId != null && options.secondarySubtitleStreamId >= 0) {
        await this.selectSubtitle(options.secondarySubtitleStreamId, 1)
      }
    }

    let minQueueLength = 10
    if (is.string(this.source) || this.source instanceof CustomIOLoader) {
      let preLoadTime = this.isLive_ ? this.options.jitterBufferMin : this.options.preLoadTime
      if (this.source instanceof CustomIOLoader) {
        preLoadTime = Math.max(preLoadTime, this.source.minBuffer)
      }
      this.formatContext.streams.forEach((stream) => {
        if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
          minQueueLength = Math.max(Math.ceil(avQ2D(stream.codecpar.framerate) * preLoadTime), minQueueLength)
        }
        else if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO && stream.codecpar.frameSize) {
          minQueueLength = Math.max(Math.ceil((stream.codecpar.sampleRate / stream.codecpar.frameSize) * preLoadTime), minQueueLength)
        }
      })
    }
    if (!this.subTaskId || this.selectedAudioStream) {
      promises.push(AVPlayer.DemuxerThread.startDemux(this.taskId, this.isLive_, minQueueLength))
    }
    if ((defined(ENABLE_PROTOCOL_DASH) || defined(ENABLE_PROTOCOL_HLS)) && this.subTaskId && this.selectedVideoStream) {
      promises.push(AVPlayer.DemuxerThread.startDemux(this.subTaskId, this.isLive_, minQueueLength))
    }

    // 在调用 play 之前调了 seek，同步到 seek 时间点
    if (this.seekedTimestamp >= 0n) {
      let maxQueueLength = 20
      this.formatContext.streams.forEach((stream) => {
        if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
          maxQueueLength = Math.max(Math.ceil(avQ2D(stream.codecpar.framerate)), maxQueueLength)
        }
      })
      if (this.videoDecoder2VideoRenderChannel) {
        promises.push(this.VideoRenderThread.syncSeekTime(this.taskId, this.seekedTimestamp, maxQueueLength))
      }
      if (this.audioDecoder2AudioRenderChannel) {
        promises.push(AVPlayer.AudioRenderThread.syncSeekTime(this.taskId, this.seekedTimestamp, maxQueueLength))
      }
      this.seekedTimestamp = NOPTS_VALUE_BIGINT
    }

    return Promise.all(promises).then(async () => {
      if (defined(ENABLE_MSE) && this.useMSE) {
        await Promise.all([
          this.video?.play(),
          this.audio?.play()
        ]).catch((error) => {
          this.fire(eventType.RESUME)
          logger.warn('the audioContext was not started. It must be resumed after a user gesture')
          if (this.video) {
            this.video.muted = true
            return this.video.play()
          }
        })
        if (this.isMediaStreamMode()) {
          if (!browser.firefox) {
            (this.video || this.audio).muted = true
          }
          const stream = this.options.container as MediaStream
          // @ts-ignore
          let captureStreamFunc = (this.video || this.audio).captureStream || (this.video || this.audio).mozCaptureStream
          const captureStream: MediaStream = captureStreamFunc.bind(this.video || this.audio)()
          const removeAudioTrack = stream.getAudioTracks()[0]
          const removeVideoTrack = stream.getVideoTracks()[0]
          if (removeAudioTrack) {
            stream.removeTrack(removeAudioTrack)
          }
          if (removeVideoTrack) {
            stream.removeTrack(removeVideoTrack)
          }
          const addAudioTrack = captureStream.getAudioTracks()[0]
          const addVideoTrack = captureStream.getVideoTracks()[0]
          if (addAudioTrack) {
            stream.addTrack(addAudioTrack)
          }
          if (addVideoTrack) {
            stream.addTrack(addVideoTrack)
          }
        }
      }
      else {
        const promises = []
        if (this.videoDecoder2VideoRenderChannel) {
          promises.push(this.VideoRenderThread.play(this.taskId))
        }
        if (this.audioDecoder2AudioRenderChannel) {
          promises.push(this.audioSourceNode.request('start', {
            port: this.audioRender2AudioWorkletChannel.port2,
            channels: this.playChannels
          }, [this.audioRender2AudioWorkletChannel.port2]))
        }
        await Promise.all(promises)
        if (this.audioSourceNode
          && (AVPlayer.audioContext.state === 'suspended'
            // @ts-ignore
            || AVPlayer.audioContext.state === 'interrupted'
          )
        ) {
          if (AVPlayer.audioContext.state === 'suspended'
            // @ts-ignore
            || AVPlayer.audioContext.state === 'interrupted'
          ) {
            this.fire(eventType.RESUME)
            logger.warn('the audioContext was not started. It must be resumed after a user gesture')
          }
          if (this.videoDecoder2VideoRenderChannel) {
            await AVPlayer.AudioRenderThread.fakePlay(this.taskId)
            this.controller.setTimeUpdateListenType(AVMediaType.AVMEDIA_TYPE_VIDEO)
          }
        }
      }
      this.status = AVPlayerStatus.PLAYED
      this.fire(eventType.PLAYED)
      this.statsController.start()
      if (this.jitterBufferController) {
        this.jitterBufferController.start()
      }
      if (defined(ENABLE_SUBTITLE_RENDER)) {
        this.startSubtitles()
      }
    })
  }

  /**
   * 暂停播放
   */
  public async pause() {

    logger.info(`call pause, taskId: ${this.taskId}`)

    if (!this.isLive_) {
      const promises = []
      if (defined(ENABLE_MSE) && this.useMSE) {
        if (this.audio) {
          this.audio.pause()
        }
        if (this.video) {
          this.video.pause()
        }
        promises.push(AVPlayer.MSEThread.pause(this.taskId))
      }
      else {
        if (this.audioSourceNode) {
          promises.push(this.audioSourceNode.request('pause'))
          // stop fake play
          promises.push(AVPlayer.AudioRenderThread.pause(this.taskId))
        }
        if (this.videoDecoder2VideoRenderChannel) {
          promises.push(this.VideoRenderThread.pause(this.taskId))
        }
      }
      return Promise.all(promises).then(() => {
        if (this.status === AVPlayerStatus.SEEKING) {
          this.lastStatus = AVPlayerStatus.PAUSED
        }
        else {
          this.status = AVPlayerStatus.PAUSED
        }
        this.fire(eventType.PAUSED)
        if (this.jitterBufferController) {
          this.jitterBufferController.stop()
        }
        if (defined(ENABLE_SUBTITLE_RENDER)) {
          this.subtitleSlots.forEach((slot) => slot.render?.pause())
        }
      })
    }
    else {
      logger.warn(`pause can only used in vod, taskId: ${this.taskId}`)
    }
  }

  private async doSeek(timestamp: int64, streamIndex: int32, options: { onBeforeSeek?: Function } = {}) {
    return this.updateSubtitles(() => this.seekMedia(timestamp, streamIndex, options))
  }

  private async seekMedia(timestamp: int64, streamIndex: int32, options: {
    onBeforeSeek?: Function
  } = {}) {

    if (defined(ENABLE_MSE) && this.useMSE) {
      await AVPlayer.MSEThread.beforeSeek(this.taskId)
    }
    else {
      await Promise.all([
        AVPlayer.AudioRenderThread?.beforeSeek(this.taskId),
        this.VideoRenderThread?.beforeSeek(this.taskId)
      ])
    }

    if (options.onBeforeSeek) {
      await options.onBeforeSeek()
    }

    if (defined(ENABLE_SUBTITLE_RENDER)) {
      await this.prepareSubtitleSeek()
    }

    let seekedTimestamp = NOPTS_VALUE_BIGINT

    if (defined(ENABLE_PROTOCOL_DASH) && this.isDash()
      || defined(ENABLE_PROTOCOL_HLS) && this.isHls()
    ) {
      if (!this.subTaskId || this.selectedAudioStream) {
        seekedTimestamp = await AVPlayer.DemuxerThread.seek(this.taskId, timestamp, AVSeekFlags.TIMESTAMP)
      }
      if (this.subTaskId && this.selectedVideoStream) {
        let ts = await AVPlayer.DemuxerThread.seek(this.subTaskId, timestamp, AVSeekFlags.TIMESTAMP)
        if (seekedTimestamp === NOPTS_VALUE_BIGINT) {
          seekedTimestamp = ts
        }
      }
    }
    else {
      seekedTimestamp = await AVPlayer.DemuxerThread.seek(this.taskId, timestamp, AVSeekFlags.FRAME, streamIndex)
    }

    if (seekedTimestamp >= 0n) {
      logger.debug(`seeked to packet timestamp: ${seekedTimestamp}, taskId: ${this.taskId}`)
    }
    else {
      logger.error(`demuxer seek failed, code: ${seekedTimestamp}, taskId: ${this.taskId}`)
    }

    if (defined(ENABLE_MSE) && this.useMSE) {
      if (seekedTimestamp >= 0n) {
        const time = await AVPlayer.MSEThread.afterSeek(this.taskId, seekedTimestamp > timestamp ? seekedTimestamp : timestamp)
        if (this.video) {
          // Safari 上播放 HDR 时 seek 之后设置 currentTime 会偶现 SourceBuffer 报错，延时一段时间
          if ((browser.safari || os.ios) && isHdr(this.selectedVideoStream.codecpar)) {
            await new Sleep(0.1)
          }
          this.video.currentTime = time
        }
        else if (this.audio) {
          this.audio.currentTime = time
        }
      }
      else {
        await AVPlayer.MSEThread.afterSeek(this.taskId, NOPTS_VALUE_BIGINT)
      }
    }
    else {
      let maxQueueLength = 20
      this.formatContext.streams.forEach((stream) => {
        if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
          maxQueueLength = Math.max(Math.ceil(avQ2D(stream.codecpar.framerate)), maxQueueLength)
        }
      })
      if (seekedTimestamp >= 0n) {
        await Promise.all([
          AVPlayer.AudioDecoderThread?.resetTask(this.taskId),
          this.VideoDecoderThread?.resetTask(this.taskId, seekedTimestamp > timestamp ? seekedTimestamp : timestamp)
        ])
        await Promise.all([
          AVPlayer.AudioRenderThread?.syncSeekTime(
            this.taskId,
            seekedTimestamp > timestamp ? seekedTimestamp : timestamp,
            maxQueueLength
          ),
          this.VideoRenderThread?.syncSeekTime(
            this.taskId,
            seekedTimestamp > timestamp ? seekedTimestamp : timestamp,
            maxQueueLength
          )
        ])
        await Promise.all([
          AVPlayer.AudioRenderThread?.afterSeek(this.taskId, seekedTimestamp > timestamp ? seekedTimestamp : timestamp),
          this.VideoRenderThread?.afterSeek(this.taskId, seekedTimestamp > timestamp ? seekedTimestamp : timestamp)
        ])
      }
      else {
        await Promise.all([
          AVPlayer.AudioRenderThread?.syncSeekTime(this.taskId, NOPTS_VALUE_BIGINT, maxQueueLength),
          this.VideoRenderThread?.syncSeekTime(this.taskId, NOPTS_VALUE_BIGINT, maxQueueLength)
        ])
        await Promise.all([
          AVPlayer.AudioRenderThread?.afterSeek(this.taskId, NOPTS_VALUE_BIGINT),
          this.VideoRenderThread?.afterSeek(this.taskId, NOPTS_VALUE_BIGINT)
        ])
      }
      if (this.jitterBufferController) {
        this.jitterBufferController.reset()
      }
    }
    if ((this.lastStatus === AVPlayerStatus.LOADED
      || this.lastStatus === AVPlayerStatus.LOADING
    )
      && seekedTimestamp >= 0n
    ) {
      this.seekedTimestamp = seekedTimestamp > timestamp ? seekedTimestamp : timestamp
    }
    if (defined(ENABLE_SUBTITLE_RENDER)) {
      const actual = seekedTimestamp >= 0n ? bigint.max(seekedTimestamp, timestamp) : this.currentTime
      await this.seekIndependentSubtitles(actual)
      this.startSubtitles()
    }

    return seekedTimestamp >= 0n ? (seekedTimestamp > timestamp ? seekedTimestamp : timestamp) : seekedTimestamp
  }

  /**
   * 跳转到指定时间戳位置播放（只支持点播）
   * 某些文件可能不会 seek 成功
   * 
   * @param timestamp 毫秒
   * @returns
   * 成功时返回 seek 之后的起播时间（毫秒）
   * 失败返回错误码（负数）
   */
  public async seek(timestamp: int64): Promise<int64> {

    if ((!is.number(timestamp) && !is.bigint(timestamp)) || timestamp < 0) {
      logger.error('invalid timestamp')
      return static_cast<int64>(errorType.INVALID_ARGUMENT)
    }
    if (is.number(timestamp)) {
      timestamp = static_cast<int64>(timestamp as double)
    }

    logger.info(`call seek, timestamp: ${timestamp}, taskId: ${this.taskId}`)

    if (!this.formatContext.streams.length) {
      logger.error(`cannot found any stream to seek, taskId: ${this.taskId}`)
      return static_cast<int64>(errorType.FORMAT_NOT_SUPPORT)
    }

    if (this.status === AVPlayerStatus.SEEKING) {
      logger.warn(`player is seeking now, taskId: ${this.taskId}`)
      return static_cast<int64>(errorType.INVALID_OPERATE)
    }

    if (!this.isLive_) {
      this.lastStatus = this.status
      this.status = AVPlayerStatus.SEEKING

      try {
        this.fire(eventType.SEEKING)
        let streamIndex = -1
        if (this.selectedVideoStream && !this.isAttachmentPicture(this.selectedVideoStream)) {
          streamIndex = this.selectedVideoStream.index
        }
        else if (this.selectedAudioStream) {
          streamIndex = this.selectedAudioStream.index
        }
        if (this.lastStatus === AVPlayerStatus.ENDED) {
          logger.debug(`replay to ${timestamp} because of player ended, taskId: ${this.taskId}`)
          const ret = await this.replayTo(timestamp)
          if (ret < 0) {
            logger.error(`seek failed, error code ${ret}`)
            return ret
          }
          this.status = AVPlayerStatus.PLAYED
          this.fire(eventType.SEEKED)
          this.fire(eventType.PLAYED)
          logger.debug(`finally seek to time ${ret}, taskId: ${this.taskId}`)
          return ret
        }
        else {
          let ret = await this.doSeek(timestamp, streamIndex)
          if (ret < 0) {
            logger.error(`seek failed, error code ${ret}, taskId: ${this.taskId}`)
            return ret
          }
          // the audio ended before the video and the seek went back before its end:
          // its render and AudioWorklet stopped pulling at the end, restart them as replayTo does
          if (this.audioEnded
            && this.audioDecoder2AudioRenderChannel
            && !await AVPlayer.AudioRenderThread.isEnd(this.taskId)
          ) {
            await AVPlayer.AudioRenderThread.restart(this.taskId)
            this.controller.setTimeUpdateListenType(AVMediaType.AVMEDIA_TYPE_AUDIO)
            this.audioEnded = false
            if (this.audioSourceNode) {
              await this.audioSourceNode.request('restart')
              if (this.lastStatus === AVPlayerStatus.PAUSED) {
                await this.audioSourceNode.request('pause')
                await AVPlayer.AudioRenderThread.pause(this.taskId)
              }
              else if (AVPlayer.audioContext.state === 'suspended'
                // @ts-ignore
                || AVPlayer.audioContext.state === 'interrupted'
              ) {
                await AVPlayer.AudioRenderThread.fakePlay(this.taskId)
              }
            }
          }
          this.status = this.lastStatus
          this.fire(eventType.SEEKED)
          logger.debug(`finally seek to time ${ret}, taskId: ${this.taskId}`)
          return ret
        }
      }
      catch {
        logger.error(`seek failed, taskId: ${this.taskId}`)
        return static_cast<int64>(errorType.UNKNOWN)
      }
      finally {
        if (this.status === AVPlayerStatus.SEEKING) {
          this.status = this.lastStatus
        }
      }
    }
    else {
      logger.warn(`seek can only used in vod, taskId: ${this.taskId}`)
      return static_cast<int64>(errorType.OPERATE_NOT_SUPPORT)
    }
  }

  /**
   * 获取流信息
   * 
   * @returns 
   */
  public getStreams() {
    return this.formatContext.streams.map((stream) => {
      return {
        ...stream,
        /**
         * 媒体类型
         */
        mediaType: dumpUtils.dumpKey(mediaType2AVMediaType, stream.codecpar.codecType),
        styledSubtitle: stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_ASS || stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_SSA,
        bitmapSubtitle: this.isBitmapSubtitle(stream.codecpar.codecId),
        subtitleSupported: stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_SUBTITLE
          && this.isCodecIdSupported(stream.codecpar.codecId, stream.codecpar.codecType),
        codecparProxy: accessof(stream.codecpar)
      }
    })
  }

  public async bufferedCue(timeSeconds: number, clusterOffset: number, length: number, relativePosition?: number) {
    if (this.selectedVideoStream) {
      return AVPlayer.DemuxerThread.bufferedCue(this.taskId, this.selectedVideoStream.index, timeSeconds, clusterOffset, length, relativePosition)
    }
  }

  /** Preferred embedded audio stream for independent playback beside native video, or -1. */
  public getHybridAudioStreamId(preferIndependent = false): number {
    if (defined(ENABLE_MSE) && support.mse && typeof AudioContext === 'function' && this.formatContext
      && this.formatContext.format !== AVFormat.AVI) {
      const streams = this.formatContext.streams
      const video = this.findBestStream(streams, AVMediaType.AVMEDIA_TYPE_VIDEO, true)
      const audio = this.findBestStream(streams, AVMediaType.AVMEDIA_TYPE_AUDIO, false)
      if (!audio || !video || this.isAttachmentPicture(video) || video.metadata[AVStreamMetadataKey.ENCRYPTION]
        || !getMseVideoType(video.codecpar)) {
        return -1
      }
      return selectHybridAudio(streams.filter((stream) => stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO)
        .map((stream) => {
          const codec = stream.codecpar.codecId
          return {
            id: stream.id,
            encrypted: !!stream.metadata[AVStreamMetadataKey.ENCRYPTION],
            independent: preferIndependent || codec === AVCodecID.AV_CODEC_ID_TRUEHD || codec === AVCodecID.AV_CODEC_ID_MLP
              || codec === AVCodecID.AV_CODEC_ID_DTS || codec === AVCodecID.AV_CODEC_ID_FLAC
              || !getMediaSource().isTypeSupported(getAudioMimeType(stream.codecpar))
          }
        }), audio.id)
    }
    return -1
  }

  /**
   * 获取当前选择播放的视频流 id
   * 
   * @returns 
   */
  public getSelectedVideoStreamId() {
    if (this.selectedVideoStream) {
      return this.selectedVideoStream.id
    }
    return -1
  }

  /**
   * 获取当前选择播放的音频流 id
   * 
   * @returns 
   */
  public getSelectedAudioStreamId() {
    if (this.selectedAudioStream) {
      return this.selectedAudioStream.id
    }
    return -1
  }

  /**
   * 获取当前选择播放的字幕流 id
   * 
   * @returns 
   */
  public getSelectedSubtitleStreamId(slot: SubtitleSlot = 0) {
    return this.subtitleSlots[slot].source?.id ?? -1
  }

  public isSubtitleEnabled(slot: SubtitleSlot = 0) {
    return !!(this.subtitleSlots[slot].render || this.subtitleSlots[slot].caption)
  }

  /** Includes independent manifest renditions as well as file and external streams. */
  public getSubtitleStreams() {
    return this.subtitleSources.map(({ id, index, language, title, stream, caption }) => {
      const codec = stream ? stream.codecpar.codecId : AVCodecID.AV_CODEC_ID_NONE
      return {
        id, index, language: caption?.service.language ?? language, title: caption?.service.title ?? title,
        captionService: caption ? (caption.service.format === 'cea608' ? 'CC' : 'SERVICE') + caption.service.number : undefined,
        easyReader: caption?.service.easyReader,
        teletextPage: stream?.metadata.teletextPage as number | undefined,
        hearingImpaired: !!caption || !!(stream?.disposition & AVDisposition.HEARING_IMPAIRED),
        styledSubtitle: codec === AVCodecID.AV_CODEC_ID_ASS || codec === AVCodecID.AV_CODEC_ID_SSA,
        bitmapSubtitle: !!caption || this.isBitmapSubtitle(codec),
        documentSubtitle: this.documentFormat(stream),
        subtitleSupported: !stream || this.isCodecIdSupported(codec, AVMediaType.AVMEDIA_TYPE_SUBTITLE)
      }
    })
  }

  /** Read new packets for the selected ASS/SSA track. A new generation includes its script header. */
  public readAssDialogues(generation: number, count: number, slot: SubtitleSlot = 0) {
    return this.subtitleSlots[slot].render?.readAssDialogues(generation, count) ?? null
  }

  private documentFormat(stream?: AVStreamInterface): 'ttml' | 'tx3g' | undefined {
    if (!stream || !this.options.delegateDocumentSubtitles) {
      return
    }
    if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_TTML) {
      return 'ttml'
    }
    if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_MOV_TEXT && stream.metadata.tx3g) {
      return 'tx3g'
    }
  }

  /** Manifest tracks can resolve to XML or MP4 only after selection. */
  public getDocumentSubtitleFormat(slot: SubtitleSlot = 0) {
    return this.documentFormat(this.subtitleSlots[slot].source?.stream)
  }

  public readDocumentSubtitles(generation: number, slot: SubtitleSlot = 0) {
    const state = this.subtitleSlots[slot]
    const update = state.render?.readDocumentSubtitles(generation)
    if (!update || update.format !== 'ttml' && update.format !== 'tx3g') {
      return null
    }
    const stream = state.source.stream
    return {
      ...update, format: update.format,
      layout: update.format === 'tx3g'
        ? { ...stream.metadata.tx3g, timescale: stream.timeBase.den / stream.timeBase.num } : undefined
    }
  }

  /** Drain transferable bitmap packets. A seek or track change starts a new generation. */
  public readBitmapSubtitles(generation: number, slot: SubtitleSlot = 0) {
    const state = this.subtitleSlots[slot]
    if (state.caption) {
      return state.caption(generation)
    }
    const update = state.render?.readBitmapSubtitles(generation) ?? null
    return update?.format === 'teletext' ? { ...update, language: state.source?.language } : update
  }

  /** Events use unshifted milliseconds. Apply the track delay only when choosing the visible window. */
  public readTextSubtitles(slot: SubtitleSlot = 0, mediaTimeMs = Number(this.currentTime), lookaheadMs = 0, historyMs = 0) {
    return this.subtitleSlots[slot].render?.readTextSubtitles(mediaTimeMs, lookaheadMs, historyMs) ?? emptyTextSubtitles
  }

  public delegateText(enabled: boolean, slot: SubtitleSlot = 0) {
    this.subtitleSlots[slot].render?.delegateText(enabled)
  }

  /** A host rendering these packets owns their pixels until the track changes or the host detaches. */
  public delegateAss(enabled: boolean, slot: SubtitleSlot = 0) {
    this.subtitleSlots[slot].render?.delegateAss(enabled)
  }

  /**
   * 获取章节信息
   * 
   * @returns 
   */
  public getChapters() {
    return this.formatContext.chapters
  }

  /**
   * 获取总时长（毫秒）
   * 
   * @returns 
   */
  public getDuration() {
    if (!this.isLive_) {
      let max = 0n
      this.formatContext.streams.forEach((stream) => {
        if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO
          || stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO
        ) {
          const duration = avRescaleQ(
            stream.duration,
            {
              den: stream.timeBase.den,
              num: stream.timeBase.num
            },
            AV_MILLI_TIME_BASE_Q
          )
          if (duration > max) {
            max = duration
          }
        }
      })
      return max
    }
    return 0n
  }

  /**
   * 停止播放
   * 
   * @returns 
   */
  public async stop(noEvent: boolean = false) {

    logger.info(`call stop, taskId: ${this.taskId}`)

    if (this.status === AVPlayerStatus.STOPPED) {
      logger.info(`player has already stopped, taskId: ${this.taskId}`)
      return
    }

    if (this.stopPending) {
      return this.stopPending
    }

    let resolve: () => void
    this.subtitleGeneration++
    this.subtitleRequests.forEach((requests) => requests.forEach((request) => request.abort()))
    this.stopPending = new Promise((r) => {
      resolve = r
    })

    if (this.ioIPCPort) {
      await (this.source as CustomIOLoader).stop().catch((error) => {
        logger.error(`stop custom ioloader error, ${error}`)
      })
    }
    else if (AVPlayer.IOThread) {
      await AVPlayer.IOThread.stop(this.taskId)
    }

    if (this.audioSourceNode) {
      // 正在 seeking 先 stop 防止 audioSourceNode 阻塞
      if (this.status === AVPlayerStatus.SEEKING) {
        await AVPlayer.AudioRenderThread.stop(this.taskId)
      }
      await this.audioSourceNode.request('stop')
      this.audioSourceNode.disconnect()
      this.audioSourceNode = null
      this.outputClock = null
    }

    if (this.status === AVPlayerStatus.SEEKING && AVPlayer.DemuxerThread) {
      await AVPlayer.DemuxerThread.stop(this.taskId)
      if ((defined(ENABLE_PROTOCOL_DASH) || defined(ENABLE_PROTOCOL_HLS)) && this.subTaskId) {
        await AVPlayer.DemuxerThread.stop(this.subTaskId)
      }
    }

    if (defined(ENABLE_SUBTITLE_RENDER)) {
      await this.subtitleUpdate
      await Promise.all(this.subtitleSlots.map((slot) => this.releaseSubtitle(slot)))
      await Promise.all(this.subtitleSources.map((source) => this.closeSubtitleRendition(source)))
    }
    if (this.VideoRenderThread) {
      await this.VideoRenderThread.unregisterTask(this.taskId)
    }
    if (AVPlayer.AudioRenderThread) {
      await AVPlayer.AudioRenderThread.unregisterTask(this.taskId)
    }
    if (this.VideoDecoderThread) {
      await this.VideoDecoderThread.unregisterTask(this.taskId)
    }
    if (AVPlayer.AudioDecoderThread) {
      await AVPlayer.AudioDecoderThread.unregisterTask(this.taskId)
    }
    if (AVPlayer.MSEThread) {
      await AVPlayer.MSEThread.unregisterTask(this.taskId)
    }
    if (AVPlayer.DemuxerThread) {
      if ((defined(ENABLE_PROTOCOL_DASH) || defined(ENABLE_PROTOCOL_HLS)) && this.subTaskId) {
        await AVPlayer.DemuxerThread.unregisterTask(this.subTaskId)
      }
      await AVPlayer.DemuxerThread.unregisterTask(this.taskId)
    }

    if (this.ioIPCPort) {
      this.ioIPCPort.destroy()
      this.ioIPCPort = null
    }
    else if (AVPlayer.IOThread) {
      await AVPlayer.IOThread.unregisterTask(this.taskId)
    }

    for (let i = 0; i < this.externalSubtitleTasks.length; i++) {
      await AVPlayer.DemuxerThread.unregisterTask(this.externalSubtitleTasks[i].taskId)
      await AVPlayer.IOThread.unregisterTask(this.externalSubtitleTasks[i].taskId)
    }

    if (this.gainNode) {
      this.gainNode.disconnect()
      this.gainNode = null
    }
    if (this.controller) {
      this.controller.destroy()
    }
    if (this.drmSession) {
      await this.drmSession.close()
      this.drmSession = null
    }
    this.detachMediaSource?.()
    this.detachMediaSource = null
    if (!this.isMediaStreamMode()) {
      const container = this.options.container as HTMLDivElement
      if (this.video) {
        container.removeChild(this.video)
        this.video = null
      }
      if (this.audio) {
        container.removeChild(this.audio)
        this.audio = null
      }
      if (this.canvas) {
        container.removeChild(this.canvas)
        this.canvas = null
      }
    }

    this.ioloader2DemuxerChannel = null
    this.demuxer2VideoDecoderChannel = null
    this.demuxer2AudioDecoderChannel = null
    this.videoDecoder2VideoRenderChannel = null
    this.audioDecoder2AudioRenderChannel = null
    this.audioRender2AudioWorkletChannel = null

    this.selectedAudioStream = null
    this.selectedVideoStream = null
    this.subtitleSources.length = 0
    this.closedCaptions = undefined
    this.subtitleSlots = [{ delay: 0 }, { delay: 0 }]
    this.source = null
    this.ext = ''
    this.subTaskId = ''
    this.subtitleTaskId = ''
    this.seekedTimestamp = NOPTS_VALUE_BIGINT

    this.statsController.stop()
    if (this.jitterBufferController) {
      this.jitterBufferController.stop()
      this.jitterBufferController = null
    }

    this.changingStreamPending.length = 0

    this.status = AVPlayerStatus.STOPPED

    resolve()
    this.stopPending = null

    if (!noEvent) {
      this.fire(eventType.STOPPED)
    }

    logger.info(`avplayer stopped, task: ${this.taskId}`)
  }

  /** Set the on-demand playback rate. The recommended range is 0.5x to 2x. */
  public setPlaybackRate(rate: number) {
    if (!this.isLive_) {
      if (!Number.isFinite(rate)) {
        return
      }
      const requested = restrain(rate, 0.3, 15)
      if (defined(ENABLE_MSE) && this.useMSE) {
        // A browser may reject a rate outside its supported range. Set the
        // element first so the pipeline cannot advance on a different clock.
        const element = this.video || this.audio
        if (element) {
          element.playbackRate = requested
        }
        this.playRate = element ? element.playbackRate : requested
        AVPlayer.MSEThread?.setPlayRate(this.taskId, this.playRate)
      }
      else {
        this.playRate = requested
        AVPlayer.AudioRenderThread?.setPlayTempo(this.taskId, this.playRate)
        this.VideoRenderThread?.setPlayRate(this.taskId, this.playRate)
        this.VideoDecoderThread?.setPlayRate(this.taskId, this.playRate)
      }
      logger.info(`player call setPlaybackRate, set ${this.playRate}, taskId: ${this.taskId}`)
    }
    else {
      logger.warn(`setPlaybackRate can only used in playback, taskId: ${this.taskId}`)
    }
  }

  /**
   * 获取倍数值
   * 
   * @returns 
   */
  public getPlaybackRate() {
    return this.playRate
  }

  /**
   * 设置音频下混到更少声道时中置声道的电平，播放中立即生效（MSE 模式下不生效）
   *
   * Set the level of the center channel when the sound is downmixed to fewer channels, applied at once while playing (no effect in MSE mode)
   *
   * @param level [0, 4] 0.707 为 -3dB（默认），1 为 0dB，1.414 为 +3dB / 0.707 is -3dB (default), 1 is 0dB, 1.414 is +3dB
   */
  public setCenterMixLevel(level: number) {
    this.centerMixLevel = restrain(level, 0, 4)
    if (!this.useMSE) {
      AVPlayer.AudioRenderThread?.setCenterMixLevel(this.taskId, this.centerMixLevel)
    }
    logger.info(`player call setCenterMixLevel, set ${this.centerMixLevel}, taskId: ${this.taskId}`)
  }

  /**
   * 获取音频下混时中置声道的电平
   *
   * Get the level of the center channel when the sound is downmixed
   *
   * @returns
   */
  public getCenterMixLevel() {
    return this.centerMixLevel ?? Math.SQRT1_2
  }

  /**
   * resume 音频
   */
  public async resume() {
    if (AVPlayer.audioContext?.state === 'suspended'
      // @ts-ignore
      || AVPlayer.audioContext?.state === 'interrupted'
    ) {
      await Promise.race([
        AVPlayer.audioContext.resume(),
        new Sleep(0.1)
      ])
      if (AVPlayer.audioContext.state === 'suspended'
        // @ts-ignore
        || AVPlayer.audioContext.state === 'interrupted'
      ) {
        logger.warn('the audioContext was not allowed to start. It must be resumed after a user gesture')
      }
      else {
        if (this.audioSourceNode) {
          this.controller.setTimeUpdateListenType(AVMediaType.AVMEDIA_TYPE_AUDIO)
        }
        this.fire(eventType.AUDIO_CONTEXT_RUNNING)
      }
    }
    if (this.video) {
      this.video.muted = false
      if (this.video.paused) {
        await this.video.play()
      }
    }
    else if (this.audio) {
      this.audio.muted = false
      if (this.audio.paused) {
        await this.audio.play()
      }
    }

    logger.info(`call resume, taskId: ${this.taskId}`)
  }
  /**
   * audioContext 是否是 suspended 状态
   */
  public isSuspended() {
    return AVPlayer.audioContext?.state === 'suspended'
      // @ts-ignore
      || AVPlayer.audioContext?.state === 'interrupted'
  }

  /**
   * 获取播放音量
   * 
   * @returns 
   */
  public getVolume() {
    return this.volume
  }

  /**
   * 设置播放音量
   * 
   * @param volume [0, 3]
   * 
   */
  public setVolume(volume: number, force: boolean = false) {
    this.volume = this.useMSE ? restrain(volume, 0, 1) : restrain(volume, 0, 3)
    if (this.gainNode && AVPlayer.audioContext) {
      this.gainNode.gain.cancelScheduledValues(AVPlayer.audioContext.currentTime)

      if (browser.firefox && !force) {
        this.gainNode.gain.setValueAtTime(this.volume, AVPlayer.audioContext.currentTime + 1)
      }
      else {
        if (this.gainNode.gain.value === 0 || this.volume === 0 || force) {
          this.gainNode.gain.value = this.volume
        }
        else {
          this.gainNode.gain.exponentialRampToValueAtTime(this.volume, AVPlayer.audioContext.currentTime + 1)
        }
      }
    }
    else if (this.video) {
      this.video.volume = this.volume
    }
    else if (this.audio) {
      this.audio.volume = this.volume
    }

    this.fire(eventType.VOLUME_CHANGE, [this.volume])

    logger.info(`player call setVolume, set ${volume}, used ${this.volume}, taskId: ${this.taskId}`)
  }

  /**
   * 
   * 获取渲染模式
   * 
   * @param mode 
   * @returns 
   */
  public getRenderMode() {
    return this.renderMode
  }

  /**
   * 设置画面填充模式
   * 
   * - 0 自适应
   * - 1 填充
   * 
   * @param mode 
   */
  public setRenderMode(mode: RenderMode) {
    this.renderMode = mode
    if (defined(ENABLE_MSE) && this.useMSE && this.video) {
      this.video.style['object-fit'] = ObjectFitMap[this.renderMode]
    }
    else {
      this.VideoRenderThread?.setRenderMode(this.taskId, mode)
    }
    logger.info(`player call setRenderMode, mode: ${mode}, taskId: ${this.taskId}`)
  }

  private getVideoTransformContext() {
    let text = ''
    if (this.renderRotate !== 0) {
      text += `rotateZ(${this.renderRotate}deg)`
    }
    if (this.flipHorizontal) {
      text += `${text.length ? ' ' : ''}scaleX(-1)`
    }
    if (this.flipVertical) {
      text += `${text.length ? ' ' : ''}scaleY(-1)`
    }
    return text
  }

  /**
   * 设置视频渲染旋转角度
   * 
   * @param angle 
   */
  public setRotate(angle: double) {
    this.renderRotate = angle
    if (defined(ENABLE_MSE) && this.useMSE && this.video) {
      this.video.style.transform = this.getVideoTransformContext()
    }
    else {
      this.VideoRenderThread?.setRenderRotate(this.taskId, angle)
    }
    logger.info(`player call setRotate, angle: ${angle}, taskId: ${this.taskId}`)
  }

  public enableHorizontalFlip(enable: boolean) {
    this.flipHorizontal = enable
    if (defined(ENABLE_MSE) && this.useMSE && this.video) {
      this.video.style.transform = this.getVideoTransformContext()
    }
    else {
      this.VideoRenderThread?.enableHorizontalFlip(this.taskId, enable)
    }
    logger.info(`player call enableHorizontalFlip, enable: ${enable}, taskId: ${this.taskId}`)
  }

  public enableVerticalFlip(enable: boolean) {
    this.flipVertical = enable
    if (defined(ENABLE_MSE) && this.useMSE && this.video) {
      this.video.style.transform = this.getVideoTransformContext()
    }
    else {
      this.VideoRenderThread?.enableVerticalFlip(this.taskId, enable)
    }
    logger.info(`player call enableVerticalFlip, enable: ${enable}, taskId: ${this.taskId}`)
  }

  /**
   * 设置是否循环播放
   * 
   * @param enable 
   */
  public setLoop(enable: boolean) {

    this.options.loop = enable

    logger.info(`call setLoop, enable: ${enable}, taskId: ${this.taskId}`)
  }

  /**
   * 
   * 设置字幕延时（毫秒）
   * 
   * @param delay 
   */
  public setSubtitleDelay(delay: int32, index: SubtitleSlot = 0) {
    const slot = this.subtitleSlots[index]
    if (!defined(ENABLE_SUBTITLE_RENDER) || slot.delay === delay || !Number.isSafeInteger(delay)) {
      return
    }
    slot.delay = delay
    slot.render?.setDelay(static_cast<int64>(delay))
    this.fire(eventType.SUBTITLE_DELAY_CHANGE, [delay, index])
    if (slot.render) {
      const render = slot.render
      this.updateSubtitles(async () => {
        if (render !== slot.render || slot.delay !== delay) {
          return
        }
        await render.beforeSeek()
        try {
          await this.positionSubtitle(slot.source, this.currentTime - render.getDelay() - render.getPreroll())
        }
        finally {
          render.start()
        }
      }).catch(() => logger.warn('Failed to refresh subtitle delay'))
    }
  }

  public getSubtitleDelay(slot: SubtitleSlot = 0) {
    return this.subtitleSlots[slot].delay
  }

  /** Disabling a slot releases its demux port. Its remembered selection
   * can be enabled again unless the other slot now owns that stream. */
  public setSubtitleEnable(enable: boolean, index: SubtitleSlot = 0) {
    if (!enable) {
      this.subtitleRequests[index].forEach((request) => request.abort())
      return this.updateSubtitles(() => this.releaseSubtitle(this.subtitleSlots[index]))
    }
    return this.requestSubtitle(index, async (signal) => {
      if (!defined(ENABLE_SUBTITLE_RENDER)) {
        return
      }
      const slot = this.subtitleSlots[index]
      if (slot.source && !slot.render && !slot.caption) {
        await this.attachSubtitle(slot.source, index, signal)
      }
    })
  }

  public swapSubtitles() {
    return this.updateSubtitles(async () => {
      this.subtitleSlots.reverse()
      const primary = this.subtitleSlots[0]
      this.subtitleTaskId = primary.render && primary.source.kind === 'rendition' ? primary.source.taskId : ''
    })
  }

  /**
   * 重置渲染视图大小
   * 
   * @param width 
   * @param height 
   */
  public resize(width: number, height: number) {
    if (!this.useMSE) {
      this.VideoRenderThread?.resize(this.taskId, width, height)
    }
    logger.info(`player call resize, width: ${width}, height: ${height}, taskId: ${this.taskId}`)
  }

  /**
   * 当前是否是 mse 播放模式
   * 
   * @returns 
   */
  public isMSE() {
    return this.useMSE
  }

  /**
   * 是否是 MediaStream 模式
   */
  public isMediaStreamMode() {
    return typeof MediaStream === 'function' && this.options.container instanceof MediaStream
  }

  /**
   * 当前是否是 live 模式
   * 
   * @returns 
   */
  public isLive() {
    return this.isLive_
  }

  /**
   * 获取视频列表（ dash 和 hls 使用）
   * 
   * @returns 
   */
  public async getVideoList() {
    return AVPlayer.IOThread?.getVideoList(this.taskId)
  }

  /**
   * 获取音频列表（ dash 和 hls 使用）
   * 
   * @returns 
   */
  public async getAudioList() {
    return AVPlayer.IOThread?.getAudioList(this.taskId)
  }

  /**
   * 获取字幕列表（ dash 和 hls 使用）
   * 
   * @returns 
   */
  public async getSubtitleList(slot: SubtitleSlot = 0) {
    const list = this.subtitleSources.filter((source) => source.kind === 'rendition')
    if (!list.length) {
      return AVPlayer.IOThread?.getSubtitleList(this.taskId)
    }
    const source = this.subtitleSlots[slot].source ?? (slot === 0 && this.subtitleTaskId
      ? list.find((item) => item.taskId === this.subtitleTaskId) : undefined)
    return {
      list: list.map((item) => ({ lang: item.language, codec: item.title })),
      selectedIndex: source?.kind === 'rendition' ? source.index : -1
    }
  }

  /**
   * 获取 status 状态
   * 
   * @returns 
   */
  public getStatus() {
    return this.status
  }

  /**
   * 是否播放了音频
   * 
   * @returns 
   */
  public hasAudio() {
    return !!this.selectedAudioStream
  }

  /**
   * 是否播放了视频
   * 
   * @returns 
   */
  public hasVideo() {
    return !!this.selectedVideoStream
  }

  /**
   * 是否播放了字幕
   * 
   * @returns 
   */
  public hasSubtitle() {
    return this.subtitleSlots.some((slot) => !!slot.source)
  }

  /**
   * 获取当前的播放源
   * 
   * @returns 
   */
  public getSource() {
    return this.source
  }

  /**
   * 获取 formatContext 对象
   * 
   * @returns 
   */
  public getFormatContext() {
    return this.formatContext
  }

  /**
   * 获取当前加载的外挂字幕
   * 
   * @returns 
   */
  public getExternalSubtitle() {
    return this.externalSubtitleTasks.map((task) => {
      return {
        source: task.source,
        lang: task.lang,
        title: task.title
      }
    })
  }

  /**
   * 获取 AVPlayerOptions
   * 
   * @returns 
   */
  public getOptions() {
    return this.options
  }

  /**
   * 获取 audioContext 声音输出 Node，可拿给外部去处理
   */
  public getAudioOutputNode(): AudioNode {
    return this.gainNode
  }

  /** Source time in seconds and the corresponding performance.now() time in milliseconds at the output device. */
  public getAudioOutputTimestamp(): { mediaTime: number, performanceTime: number } | null {
    const context = AVPlayer.audioContext
    if (!this.outputClock || this.status !== AVPlayerStatus.PLAYED || context?.state !== 'running') {
      return null
    }
    return this.outputClock.read(context)
  }

  /**
   * 判断是否处于画中画状态
   * 
   * @returns 
   */
  public isPictureInPicture() {
    if (this.useMSE) {
      return this.video && document.pictureInPictureElement === this.video
    }
    else if (this.canvas && typeof documentPictureInPicture === 'object') {
      return documentPictureInPicture.window
        && documentPictureInPicture.window.document.body.querySelector('#' + this.canvas.id) === this.canvas
    }
    return false
  }

  /**
   * 设置播放视频轨道
   * 
   * @param id 流 id，dash 和 hls 传 getVideoList 列表中的 index
   * @param smooth 平滑切换（hls 和 dash 使用，切换下一个加载的切片）
   * @returns 
   */
  public async selectVideo(id: number, smooth?: boolean, waitForPresentation = true) {
    if (defined(ENABLE_PROTOCOL_HLS) && this.isHls() || defined(ENABLE_PROTOCOL_DASH) && this.isDash()) {
      logger.info(`call IOThread selectVideo, index: ${id}, taskId: ${this.taskId}`)

      if (this.status === AVPlayerStatus.CHANGING) {
        logger.warn(`player is changing now, taskId: ${this.taskId}`)
        return
      }

      const { selectedIndex } = await AVPlayer.IOThread.getVideoList(this.taskId)
      this.lastStatus = this.status
      this.status = AVPlayerStatus.CHANGING
      this.fire(eventType.CHANGING, [AVMediaType.AVMEDIA_TYPE_VIDEO, id, selectedIndex])

      if (!smooth && !this.isLive()) {
        let currentTime = this.currentTime
        let streamIndex = -1
        if (this.selectedVideoStream) {
          streamIndex = this.selectedVideoStream.index
        }
        else if (this.selectedAudioStream) {
          streamIndex = this.selectedAudioStream.index
        }
        // beforeSeek already suspended renderers. Finish the seek on the old
        // playlist when the replacement failed, then report the failure.
        let failure: { reason: unknown } | undefined
        try {
          await this.doSeek(currentTime, streamIndex, {
            onBeforeSeek: async () => {
              try {
                await AVPlayer.IOThread.selectVideo(this.taskId, id)
              }
              catch (reason) {
                failure = { reason }
              }
            }
          })
        }
        finally {
          if (this.status === AVPlayerStatus.CHANGING) {
            this.status = this.lastStatus
          }
        }
        if (failure) {
          throw failure.reason
        }
      }
      else {
        let start = -1
        try {
          start = await AVPlayer.IOThread.selectVideo(this.taskId, id)
        }
        finally {
          if (this.status === AVPlayerStatus.CHANGING) {
            this.status = this.lastStatus
          }
        }
        // A paused or ended clock may never cross the next segment boundary.
        if (waitForPresentation && start >= 0) {
          const task = this.changingStreamPending.find((task) => {
            return task.mediaType === AVMediaType.AVMEDIA_TYPE_VIDEO
              && task.start === start
          })
          await new Promise<void>((resolve) => {
            if (task) {
              task.pending.resolve = resolve
            }
            else {
              this.changingStreamPending.push({
                pending: {
                  resolve
                },
                mediaType: AVMediaType.AVMEDIA_TYPE_VIDEO,
                start
              })
              if (!this.handleChangingStreamPendingTimer.isStarted()) {
                this.handleChangingStreamPendingTimer.start()
              }
            }
          })
        }
      }
      this.fire(eventType.CHANGED, [AVMediaType.AVMEDIA_TYPE_VIDEO, id, selectedIndex])
    }
    else {
      const stream = this.formatContext.streams.find((stream) => stream.id === id)
      if (this.selectedVideoStream
        && stream
        && stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO
        && stream !== this.selectedVideoStream
        && !(stream.disposition & AVDisposition.ATTACHED_PIC)
      ) {

        if (this.status === AVPlayerStatus.CHANGING) {
          logger.warn(`player is changing now, taskId: ${this.taskId}`)
          return
        }
        const lastSelectStreamId = this.selectedVideoStream.id
        this.lastStatus = this.status
        this.status = AVPlayerStatus.CHANGING
        this.fire(eventType.CHANGING, [AVMediaType.AVMEDIA_TYPE_VIDEO, stream.id, lastSelectStreamId])

        if (this.useMSE && defined(ENABLE_MSE)) {
          if (browser.safari) {
            this.status = this.lastStatus
            logger.fatal('safari not support switch stream in mse, please use chrome')
          }
          if (!getMseVideoType(stream.codecpar)) {
            this.status = this.lastStatus
            logger.fatal(`select video stream(${stream.index}) not support mse`)
          }
          await this.doSeek(this.currentTime, stream.index, {
            onBeforeSeek: async () => {
              await AVPlayer.DemuxerThread.changeConnectStream(this.taskId, stream.index, this.selectedVideoStream.index)
              await AVPlayer.MSEThread.reAddStream(
                this.taskId,
                stream.index,
                serializeAVCodecParameters(stream.codecpar),
                stream.timeBase,
                stream.metadata,
                stream.startTime
              )
            }
          })
        }
        else {
          if (!this.isCodecIdSupported(stream.codecpar.codecId, stream.codecpar.codecType)) {
            this.status = this.lastStatus
            logger.fatal(`select video stream(${stream.index}) not support`)
          }
          const resource = await this.getStreamDecoderResource(stream)
          await this.doSeek(this.currentTime, stream.index, {
            onBeforeSeek: async () => {
              await AVPlayer.DemuxerThread.changeConnectStream(this.taskId, stream.index, this.selectedVideoStream.index)
              await this.VideoDecoderThread.reopenDecoder(
                this.taskId,
                serializeAVCodecParameters(stream.codecpar),
                resource
              )
            }
          })
        }

        logger.info(`changed selected video stream, from ${this.selectedVideoStream.id} to ${stream.id}, taskId: ${this.taskId}`)
        this.selectedVideoStream = stream

        if (defined(ENABLE_SUBTITLE_RENDER)) {
          this.subtitleSlots.forEach((slot) => slot.render?.updateVideoResolution(stream.codecpar.width, stream.codecpar.height))
        }

        this.status = this.lastStatus
        this.fire(eventType.CHANGED, [AVMediaType.AVMEDIA_TYPE_VIDEO, stream.id, lastSelectStreamId])
      }
    }
  }

  /**
   * 设置播放音频轨道
   * 
   * @param id 流 id，dash 和 hls 传 getAudioList 列表中的 index
   * @param smooth 平滑切换（hls 和 dash 使用，切换下一个加载的切片）
   * @returns 
   */
  public async selectAudio(id: number, smooth?: boolean) {
    if (defined(ENABLE_PROTOCOL_HLS) && this.isHls() || defined(ENABLE_PROTOCOL_DASH) && this.isDash()) {
      logger.info(`call IOThread selectAudio, index: ${id}, taskId: ${this.taskId}`)

      if (this.status === AVPlayerStatus.CHANGING) {
        logger.warn(`player is changing now, taskId: ${this.taskId}`)
        return
      }

      const { selectedIndex } = await AVPlayer.IOThread.getAudioList(this.taskId)
      this.lastStatus = this.status
      this.status = AVPlayerStatus.CHANGING
      this.fire(eventType.CHANGING, [AVMediaType.AVMEDIA_TYPE_AUDIO, id, selectedIndex])

      if (!smooth && !this.isLive()) {
        let currentTime = this.currentTime
        let streamIndex = -1
        if (this.selectedVideoStream) {
          streamIndex = this.selectedVideoStream.index
        }
        else if (this.selectedAudioStream) {
          streamIndex = this.selectedAudioStream.index
        }
        await this.doSeek(currentTime, streamIndex, {
          onBeforeSeek: async () => {
            await AVPlayer.IOThread.selectAudio(this.taskId, id)
          }
        })
        this.status = this.lastStatus
      }
      else {
        const start = await AVPlayer.IOThread.selectAudio(this.taskId, id)
        this.status = this.lastStatus
        if (start >= 0) {
          const task = this.changingStreamPending.find((task) => {
            return task.mediaType === AVMediaType.AVMEDIA_TYPE_AUDIO
              && task.start === start
          })
          await new Promise<void>((resolve, reject) => {
            if (task) {
              task.pending.resolve = resolve
            }
            else {
              this.changingStreamPending.push({
                pending: {
                  resolve
                },
                mediaType: AVMediaType.AVMEDIA_TYPE_AUDIO,
                start
              })
              if (!this.handleChangingStreamPendingTimer.isStarted()) {
                this.handleChangingStreamPendingTimer.start()
              }
            }
          })
        }
      }
      this.fire(eventType.CHANGED, [AVMediaType.AVMEDIA_TYPE_AUDIO, id, selectedIndex])
    }
    else {
      const stream = this.formatContext.streams.find((stream) => stream.id === id)
      if (this.selectedAudioStream && stream && stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO && stream !== this.selectedAudioStream) {
        if (this.status === AVPlayerStatus.CHANGING) {
          logger.warn(`player is changing now, taskId: ${this.taskId}`)
          return
        }
        const lastSelectStreamId = this.selectedAudioStream.id
        this.lastStatus = this.status
        this.status = AVPlayerStatus.CHANGING
        this.fire(eventType.CHANGING, [AVMediaType.AVMEDIA_TYPE_AUDIO, stream.id, lastSelectStreamId])

        if (stream.codecpar.codecId !== this.selectedAudioStream.codecpar.codecId
          || stream.codecpar.sampleRate !== this.selectedAudioStream.codecpar.sampleRate
          || !channel.sameChannelLayout(addressof(stream.codecpar.chLayout), addressof(this.selectedAudioStream.codecpar.chLayout))
          || stream.codecpar.profile !== this.selectedAudioStream.codecpar.profile
        ) {
          if (this.useMSE && defined(ENABLE_MSE)) {
            if (browser.safari) {
              this.status = this.lastStatus
              logger.fatal('safari not support switch stream in mse, please use chrome')
            }
            let seekStreamId = stream.index
            if (this.selectedVideoStream) {
              seekStreamId = this.selectedVideoStream.index
            }
            if (!getMediaSource().isTypeSupported(getAudioMimeType(stream.codecpar))) {
              this.status = this.lastStatus
              logger.fatal(`select audio stream(${stream.index}) not support mse`)
            }
            await this.doSeek(this.currentTime, seekStreamId, {
              onBeforeSeek: async () => {
                await AVPlayer.DemuxerThread.changeConnectStream(this.taskId, stream.index, this.selectedAudioStream.index)
                await AVPlayer.MSEThread.reAddStream(this.taskId, stream.index, serializeAVCodecParameters(stream.codecpar), stream.timeBase, stream.metadata, stream.startTime)
              }
            })
          }
          else {
            if (!this.isCodecIdSupported(stream.codecpar.codecId, stream.codecpar.codecType)) {
              this.status = this.lastStatus
              logger.fatal(`select audio stream(${stream.index}) not support`)
            }
            const resource = await this.getStreamDecoderResource(stream)
            await AVPlayer.AudioDecoderThread.beforeReopenDecoder(this.taskId)
            await AVPlayer.DemuxerThread.changeConnectStream(this.taskId, stream.index, this.selectedAudioStream.index, true, true)
            await AVPlayer.AudioDecoderThread.reopenDecoder(
              this.taskId,
              serializeAVCodecParameters(stream.codecpar),
              resource
            )
            if (this.audioEnded) {
              if (this.audioDecoder2AudioRenderChannel) {
                await AVPlayer.AudioDecoderThread.resetTask(this.taskId)
                await AVPlayer.AudioRenderThread.restart(this.taskId)
                await AVPlayer.AudioRenderThread.syncSeekTime(this.taskId, this.currentTime)
                this.controller.setTimeUpdateListenType(AVMediaType.AVMEDIA_TYPE_AUDIO)
              }
              if (this.audioSourceNode) {
                await this.audioSourceNode.request('restart')
                if (AVPlayer.audioContext.state === 'suspended'
                  // @ts-ignore
                  || AVPlayer.audioContext.state === 'interrupted'
                ) {
                  await AVPlayer.AudioRenderThread.fakePlay(this.taskId)
                }
              }
              this.audioEnded = false
            }
          }
        }
        else if (defined(ENABLE_MSE) && this.useMSE) {
          // Even when the codec is identical, the old track is still queued in the
          // SourceBuffer. Switch while the demuxer is stopped and refill at the same time.
          await this.doSeek(this.currentTime, this.selectedVideoStream?.index ?? stream.index, {
            onBeforeSeek: async () => {
              await AVPlayer.DemuxerThread.changeConnectStream(this.taskId, stream.index, this.selectedAudioStream.index)
            }
          })
        }
        else {
          await AVPlayer.DemuxerThread.changeConnectStream(this.taskId, stream.index, this.selectedAudioStream.index, false)
        }

        logger.info(`changed selected audio stream, from ${this.selectedAudioStream.id} to ${stream.id}, taskId: ${this.taskId}`)

        this.selectedAudioStream = stream

        this.status = this.lastStatus
        this.fire(eventType.CHANGED, [AVMediaType.AVMEDIA_TYPE_AUDIO, stream.id, lastSelectStreamId])
      }
    }
  }

  /**
   * 设置播放字幕轨道
   * 
   * @param id 播放器流 id，兼容 DASH 和 HLS 的清单索引
   * @param index 主字幕 0，副字幕 1
   * @param signal 仅取消准备中的字幕，不影响已经完成选择的轨道
   * @returns
   */
  public async selectSubtitle(id: number, index: SubtitleSlot = 0, signal?: AbortSignal) {
    if (!defined(ENABLE_SUBTITLE_RENDER)) {
      return
    }
    if (signal?.aborted) {
      throw signal.reason
    }
    this.subtitleRequests[index].forEach((request) => request.abort())
    return this.requestSubtitle(index, async (pending) => {
      const slot = this.subtitleSlots[index]
      const source = this.subtitleSources.find((item) => item.id === id)
        || this.subtitleSources.find((item) => item.kind === 'rendition' && item.index === id)
      if (!source) {
        throw Error('Subtitle stream unavailable')
      }
      if (slot.source === source && (slot.render || slot.caption)) {
        return
      }
      const previous = slot.source?.id ?? -1
      this.fire(eventType.CHANGING, [AVMediaType.AVMEDIA_TYPE_SUBTITLE, id, previous, index])
      await this.attachSubtitle(source, index, pending)
      this.fire(eventType.CHANGED, [AVMediaType.AVMEDIA_TYPE_SUBTITLE, id, previous, index])
    }, signal)
  }

  /**
   * 播放视频下一帧，可用于逐帧播放，暂停状态下使用（不支持 mse 模式）
   */
  public async playNextFrame() {
    if (!this.useMSE && this.status === AVPlayerStatus.PAUSED && this.selectedVideoStream) {
      await this.VideoRenderThread.renderNextFrame(this.taskId)
    }
  }

  /**
   * 全屏
   */
  public enterFullscreen() {
    if (this.isMediaStreamMode()) {
      return
    }
    const element: HTMLElement = this.options.container as HTMLDivElement
    if (element.requestFullscreen) {
      element.requestFullscreen()
    }
    else if (element.mozRequestFullScreen) {
      element.mozRequestFullScreen()
    }
    else if (element.webkitRequestFullscreen) {
      element.webkitRequestFullscreen()
    }
    else if (element.msRequestFullscreen) {
      element.msRequestFullscreen()
    }
    logger.info(`player call enterFullscreen, taskId: ${this.taskId}`)
  }

  /**
   * 退出全屏
   */
  public exitFullscreen() {
    if (document.exitFullscreen) {
      document.exitFullscreen()
    }
    else if (document.mozExitFullScreen) {
      document.mozExitFullScreen()
    }
    else if (document.webkitExitFullscreen) {
      document.webkitExitFullscreen()
    }
    logger.info(`player call exitFullscreen, taskId: ${this.taskId}`)
  }

  /**
   * 获取截图
   * 
   * @param type 生成图片格式
   * @param quality 生成图片质量
   */
  public snapshot(type: 'png' | 'jpeg' | 'webp' = 'png', quality: number = 1) {
    if (defined(ENABLE_MSE) && this.useMSE && this.video) {
      const canvas = document.createElement('canvas')
      canvas.width = this.video.videoWidth
      canvas.height = this.video.videoHeight
      const context = canvas.getContext('2d')
      context.drawImage(this.video, 0, 0)
      return canvas.toDataURL(`image/${type}`, quality)
    }
    else if (this.canvas) {
      return this.canvas.toDataURL(`image/${type}`, quality)
    }
  }

  /**
   * 获取统计数据
   * 
   * @returns 
   */
  public getStats() {
    return this.GlobalData.stats
  }

  /** Current playback backends. WebCodecs does not guarantee hardware decoding. */
  public getPlaybackPaths() {
    return playbackPaths(this.GlobalData.stats, this.isMSE(), !!this.selectedVideoStream, !!this.selectedAudioStream)
  }

  /**
   * 销毁播放器
   * 
   * @returns 
   */
  public async destroy() {

    logger.info(`call destroy, taskId: ${this.taskId}`)

    if (this.status === AVPlayerStatus.DESTROYED) {
      logger.warn(`player has already destroyed, taskId: ${this.taskId}`)
      return
    }

    await this.stop()

    if (this.VideoPipelineProxy) {
      await this.VideoDecoderThread.clear()
      await this.VideoRenderThread.clear()
      await this.VideoPipelineProxy.destroy()
      this.VideoDecoderThread = null
      this.VideoPipelineProxy = null
    }

    if (this.VideoDecoderThread) {
      await this.VideoDecoderThread.clear()
      closeThread(this.VideoDecoderThread)
      this.VideoDecoderThread = null
    }

    this.VideoRenderThread = null

    if (this.GlobalData) {
      this.GlobalData.avframeList.clear((avframe) => {
        unrefAVFrame(avframe)
      })
      this.GlobalData.avpacketList.clear((avpacket) => {
        unrefAVPacket(avpacket)
      })

      mutex.destroy(addressof(this.GlobalData.avpacketListMutex))
      mutex.destroy(addressof(this.GlobalData.avframeListMutex))

      unmake(this.GlobalData)
      this.GlobalData = null
    }

    array.remove(AVPlayer.Instances, this)

    this.status = AVPlayerStatus.DESTROYED
  }

  /**
   * @hidden
   */
  public onVideoEnded(): void {
    this.videoEnded = true
    this.handleEnded()
  }

  /**
   * @hidden
   */
  public onAudioEnded(): void {
    this.audioEnded = true
    if (this.selectedVideoStream) {
      this.controller.setTimeUpdateListenType(AVMediaType.AVMEDIA_TYPE_VIDEO)
    }
    this.handleEnded()
  }

  /**
   * @hidden
   */
  public onCanvasUpdated(): void {
    this.updateCanvas = this.createCanvas()
    this.updateCanvas.width = (this.options.container as HTMLDivElement).offsetWidth * devicePixelRatio
    this.updateCanvas.height = (this.options.container as HTMLDivElement).offsetHeight * devicePixelRatio
    const canvas = (supportOffscreenCanvas()
        && (cheapConfig.USE_THREADS
            && defined(ENABLE_THREADS)
          || support.worker
            && this.options.enableWorker
        )
    )
      ? this.updateCanvas.transferControlToOffscreen()
      : this.updateCanvas
    this.VideoRenderThread.updateCanvas
      .transfer(canvas as OffscreenCanvas)
      .invoke(this.taskId, canvas)
  }

  /**
   * @hidden
   */
  public async onGetDecoderResource(mediaType: AVMediaType, codecId: AVCodecID): Promise<WebAssemblyResource | string | ArrayBuffer> {
    // Stream analysis can continue without an optional software probe.
    try {
      return await this.getResource('decoder', codecId, mediaType)
    }
    catch {
      logger.warn(`software probe unavailable for codec ${codecId}`)
    }
  }

  /**
   * @hidden
   */
  public onFirstVideoRendered(): void {
    logger.info(`first video frame rendered, taskId: ${this.taskId}`)
    this.fire(eventType.FIRST_VIDEO_RENDERED)
  }

  /**
   * @hidden
   */
  public onFirstAudioRendered(): void {
    logger.info(`first audio frame rendered, taskId: ${this.taskId}`)
    this.fire(eventType.FIRST_AUDIO_RENDERED)
  }

  /**
   * @hidden
   */
  public onAudioStutter() {
    if (this.status === AVPlayerStatus.PLAYED) {
      this.GlobalData.stats.audioStutter++
    }
  }
  /**
   * @hidden
   */
  public onVideoStutter() {
    if (this.status === AVPlayerStatus.PLAYED) {
      this.GlobalData.stats.videoStutter++
    }
  }
  /**
   * @hidden
   */
  public onVideoDiscard() {
    if (this.status === AVPlayerStatus.PLAYED) {
      this.VideoDecoderThread.setNextDiscard(this.taskId)
    }
  }

  /**
   * @hidden
   */
  public onFirstVideoRenderedAfterUpdateCanvas(): void {
    if (this.updateCanvas && !this.isMediaStreamMode()) {
      const container = this.options.container as HTMLDivElement
      if (this.canvas) {
        container.removeChild(this.canvas)
      }
      this.canvas = this.updateCanvas
      container.appendChild(this.canvas)
      this.updateCanvas = null
    }
  }

  /**
   * @hidden
   */
  public onTimeUpdate(pts: int64): void {
    this.fire(eventType.TIME, [this.currentTime])
  }

  /**
   * @hidden
   */
  public onMSESeek(time: number): void {
    const ele = this.audio || this.video
    if (!ele) {
      return
    }
    if (ele.buffered.length) {
      ele.currentTime = time
    }
    else {
      const currentTime = ele.currentTime
      setTimeout(() => {
        // a seek made meanwhile already moved the element, keep it
        if (ele.currentTime === currentTime) {
          ele.currentTime = time
        }
      }, 500)
    }
  }

  /** @hidden */
  public onMSEDemand(enabled: boolean) {
    AVPlayer.DemuxerThread?.setPrefetchEnabled(this.taskId, enabled)
    if (this.subTaskId) {
      AVPlayer.DemuxerThread?.setPrefetchEnabled(this.subTaskId, enabled)
    }
  }

  /** @hidden */
  public onMSEEviction(time: number) {
    if (!this.useMSE || this.status !== AVPlayerStatus.PLAYED && this.status !== AVPlayerStatus.PAUSED) {
      return
    }
    const element = this.video || this.audio
    if (!element || Math.abs(element.currentTime - time) > 0.5) {
      return
    }
    if (!this.isLive()) {
      this.seek(BigInt(Math.round(element.currentTime * 1000))).catch((error) => this.onError(error))
    }
    else {
      const ranges = element.buffered
      for (let i = 0; i < ranges.length; i++) {
        if (ranges.start(i) > element.currentTime) {
          element.currentTime = ranges.start(i)
          break
        }
      }
    }
  }
  /**
   * @hidden
   */
  public onMasterTimerUpdate(time: int64) {
    AVPlayer.AudioRenderThread?.setMasterTime(this.taskId, time)
    AVPlayer.VideoRenderThread?.setMasterTime(this.taskId, time)
  }

  /**
   * @hidden
   */
  public onAudioContextStateChange() {
    // @ts-ignore
    if (AVPlayer.audioContext.state === 'interrupted'
      || AVPlayer.audioContext.state === 'suspended'
    ) {
      if (this.status === AVPlayerStatus.PLAYED || this.status === AVPlayerStatus.PAUSED) {
        logger.warn(`the audioContext state changed to ${AVPlayer.audioContext.state}. It may be resumed after a user gesture`)
        AVPlayer.AudioRenderThread.fakePlay(this.taskId)
        this.fire(eventType.RESUME)
      }
    }
  }

  /**
   * @hidden
   */
  public onError(error: Error) {
    this.fire(eventType.ERROR, [error])
  }

  static async detectHDR() {
    const adapter = await navigator.gpu.requestAdapter()
    if (!adapter) {
      return
    }
    const device = await adapter.requestDevice()
    if (!device) {
      return
    }

    const canvas = document.createElement('canvas')
    const context = canvas.getContext('webgpu')
    if (!context) {
      device.destroy()
      return
    }
    const colorSpace = matchMedia('(color-gamut: p3)').matches
      ? 'display-p3'
      : 'srgb'

    try {
      context.configure({
        device,
        format: 'rgba16float',
        colorSpace,
        // @ts-ignore
        toneMapping: {
          mode: 'extended'
        },
        alphaMode: 'opaque'
      })

      // @ts-ignore
      const actualConfig = context.getConfiguration()

      // @ts-ignore
      const extendedToneMapping = actualConfig?.toneMapping?.mode === 'extended'
        && actualConfig.format === 'rgba16float'

      AVPlayer.canUseHDRRender = extendedToneMapping
      AVPlayer.outputHDRCanvasColorSpace = actualConfig?.colorSpace ?? 'srgb'
    }
    catch (e) {}
    device.destroy()
    AVPlayer.hdrRenderDetect = true
  }

  static async onHDRMediaChange(event: MediaQueryListEvent) {
    if (event.matches && !AVPlayer.hdrRenderDetect) {
      await AVPlayer.detectHDR()
    }
    AVPlayer.canUseHDRRender = event.matches
    AVPlayer.Instances.forEach((player) => {
      if (player.VideoRenderThread) {
        player.VideoRenderThread.enableHDRRender(player.taskId, AVPlayer.canUseHDRRender)
      }
    })
  }

  private async createVideoDecoderThread(enableWorker: boolean = true) {

    if (this.VideoDecoderThread) {
      return
    }

    if (cheapConfig.USE_THREADS
      || !support.worker
      || !enableWorker
      || !supportOffscreenCanvas()
      || !defined(ENABLE_WORKER_PROXY)
    ) {
      this.VideoDecoderThread = await createThreadFromClass(VideoDecodePipeline, {
        name: 'VideoDecoderThread'
      }).run()
      this.VideoDecoderThread.setLogLevel(AVPlayer.level)
      this.VideoRenderThread = AVPlayer.VideoRenderThread
    }
    else {
      this.VideoPipelineProxy = new VideoPipelineProxy()
      await this.VideoPipelineProxy.run()
      this.VideoPipelineProxy.setLogLevel(AVPlayer.level)
      this.VideoDecoderThread = this.VideoPipelineProxy.VideoDecodePipeline as Thread<VideoDecodePipeline>
      this.VideoRenderThread = this.VideoPipelineProxy.VideoRenderPipeline as Thread<VideoRenderPipeline>
    }

    if (support.webgpu && !AVPlayer.hdrMedia) {
      const media = matchMedia('(dynamic-range: high)')
      if (media.matches) {
        await AVPlayer.detectHDR()
      }
      media.addEventListener('change', AVPlayer.onHDRMediaChange)
      if (AVPlayer.hdrMedia) {
        AVPlayer.hdrMedia.removeEventListener('change', AVPlayer.onHDRMediaChange)
      }
      AVPlayer.hdrMedia = media
    }
  }

  /**
   * @hidden
   */
  static async startDemuxPipeline(enableWorker: boolean = true) {
    if (AVPlayer.DemuxThreadReady) {
      return AVPlayer.DemuxThreadReady
    }

    return AVPlayer.DemuxThreadReady = new Promise(async (resolve) => {
      if (cheapConfig.USE_THREADS || !support.worker || !enableWorker || !defined(ENABLE_WORKER_PROXY)) {
        AVPlayer.IOThread = await createThreadFromClass(IOPipeline, {
          name: 'IOThread'
        }).run()
        AVPlayer.IOThread.setLogLevel(AVPlayer.level)

        AVPlayer.DemuxerThread = await createThreadFromClass(DemuxPipeline, {
          name: 'DemuxerThread'
        }).run()
        AVPlayer.DemuxerThread.setLogLevel(AVPlayer.level)
      }
      else {
        AVPlayer.IODemuxProxy = new IODemuxPipelineProxy()
        await AVPlayer.IODemuxProxy.run()
        AVPlayer.IODemuxProxy.setLogLevel(AVPlayer.level)
        AVPlayer.IOThread = AVPlayer.IODemuxProxy.IOPipeline as Thread<IOPipeline>
        AVPlayer.DemuxerThread = AVPlayer.IODemuxProxy.DemuxPipeline as Thread<DemuxPipeline>
      }
      resolve()
    })
  }

  static async startAudioContext() {
    if (!AVPlayer.audioContext) {
      AVPlayer.audioContext = new (AudioContext || webkitAudioContext)()
    }

    AVPlayer.audioContext.addEventListener('statechange', () => {
      array.each(AVPlayer.Instances, (player) => {
        player.onAudioContextStateChange()
      })
    })

    if (support.audioWorklet) {
      if (defined(ENV_WEBPACK) && !defined(ENV_CSP)) {
        await registerProcessor(
          AVPlayer.audioContext,
          defined(ENABLE_THREADS)
          && cheapConfig.USE_THREADS
          && (!browser.safari || browser.checkVersion(browser.version, '16.1', true))
          && (!os.ios || browser.checkVersion(os.version, '16.1', true))
            ? require.resolve('../../avrender/src/pcm/AudioSourceWorkletProcessor2')
            : require.resolve('../../avrender/src/pcm/AudioSourceWorkletProcessor')
        )
      }
      else {
        await AVPlayer.audioContext.audioWorklet.addModule(defined(ENABLE_THREADS)
          && cheapConfig.USE_THREADS
          && (!browser.safari || browser.checkVersion(browser.version, '16.1', true))
          && (!os.ios || browser.checkVersion(os.version, '16.1', true))
          ? new URL('../../avrender/dist/AudioSourceWorkletProcessor2Worklet.js', import.meta.url)
          : new URL('../../avrender/dist/AudioSourceWorkletProcessorWorklet.js', import.meta.url))
      }
    }
  }

  /**
   * @hidden
   */
  static async startAudioPipeline(enableWorker: boolean = true) {
    if (AVPlayer.AudioThreadReady) {
      return AVPlayer.AudioThreadReady
    }

    return AVPlayer.AudioThreadReady = new Promise(async (resolve) => {

      await AVPlayer.startAudioContext()

      if (cheapConfig.USE_THREADS || !support.worker || !enableWorker || !defined(ENABLE_WORKER_PROXY)) {
        AVPlayer.AudioDecoderThread = await createThreadFromClass(AudioDecodePipeline, {
          name: 'AudioDecoderThread'
        }).run()
        AVPlayer.AudioDecoderThread.setLogLevel(AVPlayer.level)

        AVPlayer.AudioRenderThread = await createThreadFromClass(AudioRenderPipeline, {
          name: 'AudioRenderThread'
        }).run()
        AVPlayer.AudioRenderThread.setLogLevel(AVPlayer.level)
      }
      else {
        AVPlayer.AudioPipelineProxy = new AudioPipelineProxy()
        await AVPlayer.AudioPipelineProxy.run()
        AVPlayer.AudioPipelineProxy.setLogLevel(AVPlayer.level)
        AVPlayer.AudioDecoderThread = AVPlayer.AudioPipelineProxy.AudioDecodePipeline as Thread<AudioDecodePipeline>
        AVPlayer.AudioRenderThread = AVPlayer.AudioPipelineProxy.AudioRenderPipeline as Thread<AudioRenderPipeline>
      }
      resolve()
    })
  }

  /**
   * @hidden
   */
  static async startVideoRenderPipeline(enableWorker: boolean = true) {
    if (AVPlayer.VideoThreadReady) {
      return AVPlayer.VideoThreadReady
    }

    return AVPlayer.VideoThreadReady = new Promise(async (resolve) => {
      if (cheapConfig.USE_THREADS || !support.worker || !enableWorker || !supportOffscreenCanvas() || !defined(ENABLE_WORKER_PROXY)) {
        AVPlayer.VideoRenderThread = await createThreadFromClass(VideoRenderPipeline, {
          name: 'VideoRenderThread',
          disableWorker: !supportOffscreenCanvas()
        }).run()
        AVPlayer.VideoRenderThread.setLogLevel(AVPlayer.level)
      }
      resolve()
    })
  }

  /**
   * @hidden
   */
  static async startMSEPipeline(enableWorker: boolean = true) {
    if (defined(ENABLE_MSE)) {
      if (AVPlayer.MSEThreadReady) {
        return AVPlayer.MSEThreadReady
      }
      return AVPlayer.MSEThreadReady = new Promise(async (resolve) => {
        // A managed source needs an object URL in the element's source list alongside its HLS alternative.
        const workerMSE = support.workerMSE && typeof ManagedMediaSource !== 'function'
        if (cheapConfig.USE_THREADS || !support.worker || !enableWorker || !workerMSE || !defined(ENABLE_WORKER_PROXY)) {
          const MSEPipeline = (await import('./mse/MSEPipeline')).default
          AVPlayer.MSEThread = await createThreadFromClass(MSEPipeline, {
            name: 'MSEThread',
            disableWorker: !workerMSE || !enableWorker
          }).run()
          AVPlayer.MSEThread.setLogLevel(AVPlayer.level)
        }
        else {
          await import('./mse/MSEPipeline')
          AVPlayer.MSEPipelineProxy = new MSEPipelineProxy()
          await AVPlayer.MSEPipelineProxy.run()
          AVPlayer.MSEPipelineProxy.setLogLevel(AVPlayer.level)
          AVPlayer.MSEThread = AVPlayer.MSEPipelineProxy.MSEPipeline as Thread<MSEPipeline>
        }
        resolve()
      })
    }
  }

  /**
   * 提前运行所有管线
   */
  static async startPipelines(enableWorker: boolean = true) {
    await AVPlayer.startDemuxPipeline(enableWorker)
    await AVPlayer.startAudioPipeline(enableWorker)
    await AVPlayer.startVideoRenderPipeline(enableWorker)
    await AVPlayer.startMSEPipeline(enableWorker)
    logger.info('AVPlayer pipelines started')
  }

  /**
   * 停止所有管线
   */
  static async stopPipelines() {
    if (AVPlayer.VideoRenderThread) {
      await AVPlayer.VideoRenderThread.clear()
      closeThread(AVPlayer.VideoRenderThread)
    }

    if (AVPlayer.AudioPipelineProxy) {
      await AVPlayer.AudioRenderThread.clear()
      await AVPlayer.AudioDecoderThread.clear()
      await AVPlayer.AudioPipelineProxy.destroy()
      AVPlayer.AudioRenderThread = null
      AVPlayer.AudioDecoderThread = null
    }
    if (AVPlayer.AudioRenderThread) {
      await AVPlayer.AudioRenderThread.clear()
      closeThread(AVPlayer.AudioRenderThread)
    }
    if (AVPlayer.AudioDecoderThread) {
      await AVPlayer.AudioDecoderThread.clear()
      closeThread(AVPlayer.AudioDecoderThread)
    }

    if (AVPlayer.IODemuxProxy) {
      await AVPlayer.DemuxerThread.clear()
      await AVPlayer.IOThread.clear()
      await AVPlayer.IODemuxProxy.destroy()
      AVPlayer.DemuxerThread = null
      AVPlayer.IOThread = null
    }
    if (AVPlayer.DemuxerThread) {
      await AVPlayer.DemuxerThread.clear()
      closeThread(AVPlayer.DemuxerThread)
    }
    if (AVPlayer.IOThread) {
      await AVPlayer.IOThread.clear()
      closeThread(AVPlayer.IOThread)
    }

    if (defined(ENABLE_MSE)) {
      if (AVPlayer.MSEPipelineProxy) {
        await AVPlayer.MSEThread.clear()
        AVPlayer.MSEPipelineProxy.destroy()
        AVPlayer.MSEThread = null
      }
      if (AVPlayer.MSEThread) {
        await AVPlayer.MSEThread.clear()
        closeThread(AVPlayer.MSEThread)
      }
    }
    if (AVPlayer.hdrMedia) {
      AVPlayer.hdrMedia.removeEventListener('change', AVPlayer.onHDRMediaChange)
      AVPlayer.hdrMedia = null
    }

    AVPlayer.AudioPipelineProxy = null
    AVPlayer.AudioDecoderThread = null
    AVPlayer.IODemuxProxy = null
    AVPlayer.DemuxerThread = null
    AVPlayer.IOThread = null
    AVPlayer.audioContext = null
    AVPlayer.MSEThread = null
    AVPlayer.MSEPipelineProxy = null

    AVPlayer.DemuxThreadReady = null
    AVPlayer.VideoThreadReady = null
    AVPlayer.AudioThreadReady = null
    AVPlayer.MSEThreadReady = null

    logger.info('AVPlayer pipelines stopped')

  }

  /**
   * 设置日志等级
   * 
   * @param level 
   */
  static setLogLevel(level: number) {
    AVPlayer.level = level
    logger.setLevel(level)

    if (AVPlayer.IOThread) {
      AVPlayer.IOThread.setLogLevel(level)
    }
    if (AVPlayer.DemuxerThread) {
      AVPlayer.DemuxerThread.setLogLevel(level)
    }
    if (AVPlayer.AudioDecoderThread) {
      AVPlayer.AudioDecoderThread.setLogLevel(level)
    }
    if (AVPlayer.AudioRenderThread) {
      AVPlayer.AudioRenderThread.setLogLevel(level)
    }
    if (AVPlayer.VideoRenderThread) {
      AVPlayer.VideoRenderThread.setLogLevel(level)
    }
    if (AVPlayer.MSEThread) {
      AVPlayer.MSEThread.setLogLevel(level)
    }

    logger.info(`set log level: ${level}`)
  }

  public on(event: typeof eventType.LOADING, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.LOADED, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.PLAYING, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.PLAYED, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.PAUSED, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.STOPPED, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.ENDED, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.SEEKING, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.SEEKED, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.CHANGING, listener: typeof playerEventChanging, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.CHANGED, listener: typeof playerEventChanged, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.RESUME, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.TIME, listener: typeof playerEventTime, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.STREAM_UPDATE, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.FIRST_AUDIO_RENDERED, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.FIRST_VIDEO_RENDERED, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.ERROR, listener: typeof playerEventError, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.TIMEOUT, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.AUDIO_CONTEXT_RUNNING, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.PROGRESS, listener: typeof playerEventProgress, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.VOLUME_CHANGE, listener: typeof playerEventVolumeChange, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.SUBTITLE_STREAMS_CHANGE, listener: typeof playerEventNoParam, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: typeof eventType.SUBTITLE_DELAY_CHANGE, listener: typeof playerEventSubtitleDelayChange, options?: Partial<EmitterOptions>): AVPlayer

  public on(event: string, listener: Fn, options?: Partial<EmitterOptions>): AVPlayer
  public on(event: string, listener: Fn, options: Partial<EmitterOptions> = {}) {
    super.on(event, object.extend({
      fn: listener
    }, options))
    return this
  }
  public one(event: string, listener: Fn, options: Partial<EmitterOptions> = {}) {
    super.on(event, object.extend({
      fn: listener,
      max: 1
    }, options))
    return this
  }
}
