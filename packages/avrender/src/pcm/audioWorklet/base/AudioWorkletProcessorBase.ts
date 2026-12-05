/*
 * libmedia AudioWorkletProcessorBase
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
  type Data,
  os
} from '@libmedia/common'

import {
  IPCPort
} from '@libmedia/common/network'

import pcmBufferLength from '../pcmBufferLength'

declare const currentTime: number
declare const sampleRate: number

export default abstract class AudioWorkletProcessorBase extends AudioWorkletProcessor {

  protected ipcPort: IPCPort
  protected trackOutputClock = false
  protected clockInterrupted = false
  protected bufferLength = pcmBufferLength(undefined, false, os.windows || os.mac || os.linux)

  constructor() {
    super()
    this.ipcPort = new IPCPort(this.port)
  }

  public async request(method: string, params?: Data, transfer?: any[]) {
    return this.ipcPort.request(method, params, transfer)
  }

  public notify(method: string, params?: Data, transfer?: any[]) {
    this.ipcPort.notify(method, params, transfer)
  }

  protected configureOutput(options?: { trackOutputClock?: boolean, bufferLength?: number }) {
    this.trackOutputClock = !!options?.trackOutputClock
    this.bufferLength = pcmBufferLength(options?.bufferLength, this.trackOutputClock, os.windows || os.mac || os.linux)
  }

  protected interruptClock() {
    if (this.trackOutputClock) {
      this.clockInterrupted = true
      this.ipcPort.notify('outputClock', { contextTime: currentTime, mediaTime: 0, duration: 0 })
    }
  }

  protected reportClock(mediaTime: number, duration: number, sampleOffset: number) {
    const offset = sampleOffset / sampleRate
    this.clockInterrupted = false
    if (duration > offset) {
      this.ipcPort.notify('outputClock', { contextTime: currentTime, mediaTime: mediaTime + offset, duration: duration - offset })
    }
  }
}
