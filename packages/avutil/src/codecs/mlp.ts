/*
 * libmedia ac3 util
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

import type { Uint8ArrayInterface } from '@libmedia/common/io'

const MlpQuants = [16, 20, 24]

// The 5-bit MLP channel assignment identifies an ordered set of speaker
// positions. These are native FFmpeg channel masks, including the LFE bit.
const MlpLayout = [
  0x004, 0x003, 0x103, 0x033, 0x00b, 0x10b, 0x03b, 0x007,
  0x107, 0x037, 0x00f, 0x10f, 0x03f, 0x107, 0x037, 0x00f,
  0x10f, 0x03f, 0x03b, 0x037, 0x03f
]

// Each TrueHD assignment bit adds a channel or a pair. The wide, surround
// direct and second LFE masks extend past 32 bits, so combine them by addition.
const ThdLayout = [
  0x003, 0x004, 0x008, 0x600, 0x5000, 0x0c0, 0x030, 0x100, 0x800,
  0x600000000, 0x180000000, 0x2000, 0x800000000
]

function trueHDLayout(map: number) {
  let layout = 0
  for (let i = 0; i < ThdLayout.length; i++) {
    if ((map >>> i) & 1) {
      layout += ThdLayout[i]
    }
  }
  return layout
}

function channelCount(layout: number) {
  let count = 0
  while (layout > 0) {
    count += layout % 2
    layout = Math.floor(layout / 2)
  }
  return count
}

function mlpSampleRate(rateBits: number) {
  if (rateBits === 0xf) {
    return 0
  }
  return (rateBits & 8 ? 44100 : 48000) << (rateBits & 7)
}

export interface MlpHeaderInfo {
  syncWord: uint32
  streamType: 0xbb | 0xba
  group1Bits: int32
  group2Bits: int32
  group1SampleRate: int32
  group2SampleRate: int32
  channelArrangement: int32
  channelsMlp: int32
  channelLayoutMlp: int32
  channelModifierThdStream0: int32
  channelModifierThdStream1: int32
  channelModifierThdStream2: int32
  channelsThdStream1: int32
  channelsThdStream2: int32
  channelLayoutThdStream1: number
  channelLayoutThdStream2: number
  accessUnitSize: int32
  accessUnitSizePow2: int32
  isVbr: int32
  peakBitrate: int32
  numSubStreams: int32
  extendedSubstreamInfo: int32
  substreamInfo: int32
  sampleRate: int32
  channels: int32
}

function hasMajorSync(buf: Uint8ArrayInterface, offset: number) {
  return buf.length >= offset + 28
    && buf[offset] === 0xf8 && buf[offset + 1] === 0x72 && buf[offset + 2] === 0x6f
    && (buf[offset + 3] === 0xba || buf[offset + 3] === 0xbb)
}

export function parseHeader(buf: Uint8ArrayInterface): MlpHeaderInfo | number {
  // PES payloads start with a four-byte access unit header. A raw major
  // sync record begins directly at the sync word. Avoid copying the payload.
  const offset = hasMajorSync(buf, 0) ? 0 : 4
  if (offset && !hasMajorSync(buf, offset)) {
    return -1
  }
  const streamType = buf[offset + 3] as 0xba | 0xbb
  const trueHD = streamType === 0xba
  if (trueHD && (buf[offset + 25] & 1)) {
    const headerSize = 30 + 2 * (buf[offset + 26] >>> 4)
    if (buf.length < offset + headerSize) {
      return -1
    }
  }

  const rateBits = buf[offset + (trueHD ? 4 : 5)] >>> 4
  const sampleRate = mlpSampleRate(rateBits)
  const group1Bits = trueHD ? 24 : MlpQuants[buf[offset + 4] >>> 4]
  if (!sampleRate || !group1Bits) {
    return -2
  }

  const assignment = (buf[offset + 5] << 16) | (buf[offset + 6] << 8) | buf[offset + 7]
  const channelArrangement = trueHD ? (assignment >>> 15) & 31 : assignment & 31
  const channelLayoutMlp = trueHD ? 0 : MlpLayout[channelArrangement] || 0
  const channelLayoutThdStream1 = trueHD ? trueHDLayout(channelArrangement) : 0
  const channelLayoutThdStream2 = trueHD ? trueHDLayout(assignment & 0x1fff) : 0
  const channelsMlp = channelCount(channelLayoutMlp)
  const channelsThdStream1 = channelCount(channelLayoutThdStream1)
  const channelsThdStream2 = channelCount(channelLayoutThdStream2)
  const channels = channelsThdStream2 || channelsThdStream1 || channelsMlp
  if (!channels) {
    return -2
  }

  const peak = ((buf[offset + 14] & 0x7f) << 8) | buf[offset + 15]
  return {
    syncWord: 0xf8726f00 + streamType,
    streamType,
    group1Bits,
    group2Bits: trueHD ? 0 : MlpQuants[buf[offset + 4] & 15] || 0,
    group1SampleRate: sampleRate,
    group2SampleRate: trueHD ? 0 : mlpSampleRate(buf[offset + 5] & 15),
    channelArrangement,
    channelsMlp,
    channelLayoutMlp,
    channelModifierThdStream0: trueHD ? assignment >>> 22 : -1,
    channelModifierThdStream1: trueHD ? (assignment >>> 20) & 3 : -1,
    channelModifierThdStream2: trueHD ? (assignment >>> 13) & 3 : -1,
    channelsThdStream1,
    channelsThdStream2,
    channelLayoutThdStream1,
    channelLayoutThdStream2,
    accessUnitSize: 40 << (rateBits & 7),
    accessUnitSizePow2: 64 << (rateBits & 7),
    isVbr: buf[offset + 14] >>> 7,
    peakBitrate: Math.floor((peak * sampleRate + 8) / 16),
    numSubStreams: buf[offset + 16] >>> 4,
    extendedSubstreamInfo: buf[offset + 16] & 3,
    substreamInfo: buf[offset + 17],
    sampleRate,
    channels
  }
}
