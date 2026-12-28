// SPDX-License-Identifier: LGPL-3.0-or-later

import { memcpyFromUint8Array } from '@libmedia/cheap'
import { avMalloc, AVChannelOrder, type AVStream } from '@libmedia/avutil'
import { mlp } from '@libmedia/avutil/internal'
import { VC1HeaderReader } from '../vc1'
import type { MpegpsStreamContext, MpegtsStreamContext } from '../type'

export function probeVC1(stream: AVStream, payload: Uint8Array) {
  if (stream.codecpar.extradata) {
    return false
  }
  const context = stream.privData as MpegpsStreamContext | MpegtsStreamContext
  if (!context.vc1) {
    context.vc1 = new VC1HeaderReader()
  }
  const config = context.vc1.push(payload)
  if (!config) {
    return false
  }
  context.vc1 = undefined
  stream.codecpar.width = config.width
  stream.codecpar.height = config.height
  stream.codecpar.extradata = avMalloc(config.extradata.length)
  memcpyFromUint8Array(stream.codecpar.extradata, config.extradata.length, config.extradata)
  stream.codecpar.extradataSize = config.extradata.length
  return config.closedEntry
}

export function probeMLP(stream: AVStream, payload: Uint8Array) {
  if (stream.codecpar.sampleRate > 0 && stream.codecpar.chLayout.nbChannels > 0) {
    return
  }
  const info = mlp.parseHeader(payload)
  if (typeof info === 'number') {
    return
  }
  stream.codecpar.sampleRate = info.sampleRate
  stream.codecpar.chLayout.nbChannels = info.channels
  stream.codecpar.frameSize = info.accessUnitSize
  stream.codecpar.chLayout.order = AVChannelOrder.AV_CHANNEL_ORDER_NATIVE
  stream.codecpar.chLayout.u.mask = static_cast<uint64>(info.channelLayoutThdStream2 || info.channelLayoutThdStream1 || info.channelLayoutMlp)
}
