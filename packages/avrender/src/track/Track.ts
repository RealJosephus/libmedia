/*
 * libmedia Track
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
  object,
  logger
} from '@libmedia/common'
import contiguousBufferedTime from './contiguousBufferedTime'

enum Operator {
  ADD,
  REMOVE,
  UPDATE_TIMESTAMP_OFFSET,
  CALLBACK,
  CHANGE_MIME_TYPE
}

export type TrackOptions = {
  mediaBufferMax?: number
}

const defaultTrackOptions = {
  mediaBufferMax: 10
}

export default class Track {

  protected sourceBuffer: SourceBuffer

  private operatorQueue: {
    operator: Operator
    buffer?: Uint8Array
    start?: number
    end?: number
    timestampOffset?: number
    type?: string
    mode?: AppendMode
    callback?: (...args: any[]) => void
  }[]

  private updating: boolean

  private lastRemoveTime: number

  private paddingCallback: (...args: any[]) => void

  protected options: TrackOptions

  private ending: boolean

  public onQuotaExceededError?: () => void

  public onEnded?: () => void
  public onBufferEvicted?: (removed: TimeRanges) => void
  private readonly bufferedChange = (event: Event) => {
    const removed = (event as Event & { removedRanges: TimeRanges }).removedRanges
    if (removed?.length) {
      this.onBufferEvicted?.(removed)
    }
  }

  constructor(options: TrackOptions = {}) {
    this.options = object.extend({}, defaultTrackOptions, options)

    this.operatorQueue = []
    this.updating = false

    this.lastRemoveTime = 0
    this.ending = false
  }

  public setSourceBuffer(sourceBuffer: SourceBuffer) {
    if (this.sourceBuffer) {
      this.sourceBuffer.removeEventListener('bufferedchange', this.bufferedChange)
      this.sourceBuffer.onupdateend = null
      this.sourceBuffer.onerror = null
    }
    this.sourceBuffer = sourceBuffer
    this.sourceBuffer.addEventListener('bufferedchange', this.bufferedChange)
    this.sourceBuffer.onupdateend = () => {
      // abort() queues updateend. A seek may already have started a remove or
      // append by the time that old event arrives. Only drain an idle buffer.
      if (this.sourceBuffer !== sourceBuffer || sourceBuffer.updating) {
        return
      }
      if (this.paddingCallback) {
        this.paddingCallback()
        this.paddingCallback = null
      }

      if (this.operatorQueue && this.operatorQueue.length) {
        this.enqueue()
      }
      else {
        this.updating = false
        if (this.ending) {
          if (this.onEnded) {
            this.onEnded()
          }
        }
      }
    }
    this.sourceBuffer.onerror = (error) => {
      logger.error(`track update buffer error: ${error}`)
    }
  }

  public changeMimeType(type: string, mode: AppendMode) {
    if (this.sourceBuffer) {
      this.operatorQueue.push({
        operator: Operator.CHANGE_MIME_TYPE,
        type,
        mode
      })

      if (!this.updating) {
        this.enqueue()
      }
    }
  }

  public enqueue() {
    if (this.operatorQueue.length) {
      const operator = this.operatorQueue.shift()
      if (operator.operator === Operator.ADD) {
        try {
          this.sourceBuffer.appendBuffer(operator.buffer as BufferSource)
          this.updating = true
          if (operator.callback) {
            this.paddingCallback = operator.callback
          }
        }
        catch (error) {
          if (error instanceof DOMException && error.name === 'QuotaExceededError') {
            // buffer 满了，返回队列重新操作
            this.operatorQueue.unshift(operator)
            if (this.onQuotaExceededError) {
              this.onQuotaExceededError()
            }
            this.updating = false
          }
          else if (error instanceof DOMException && error.name === 'InvalidStateError' && !this.bufferedRanges()) {
            // A worker can lose its attachment between checking readyState and appending.
            this.updating = false
            operator.callback?.()
            for (const queued of this.operatorQueue.splice(0)) {
              queued.callback?.()
            }
          }
          else {
            throw error
          }
        }
      }
      else if (operator.operator === Operator.REMOVE) {
        this.sourceBuffer.remove(operator.start, operator.end)
        this.updating = true
        if (operator.callback) {
          this.paddingCallback = operator.callback
        }
      }
      else if (operator.operator === Operator.UPDATE_TIMESTAMP_OFFSET) {
        this.sourceBuffer.timestampOffset = operator.timestampOffset
        if (operator.callback) {
          operator.callback()
        }
        if (this.operatorQueue.length) {
          this.enqueue()
        }
        else {
          this.updating = false
        }
      }
      else if (operator.operator === Operator.CALLBACK) {
        if (operator.callback) {
          operator.callback()
        }
        if (this.operatorQueue.length) {
          this.enqueue()
        }
        else {
          this.updating = false
        }
      }
      else if (operator.operator === Operator.CHANGE_MIME_TYPE) {
        this.sourceBuffer.changeType(operator.type)
        this.sourceBuffer.mode = operator.mode
        this.sourceBuffer.timestampOffset = 0
        // changeType is synchronous and does not dispatch updateend.
        if (this.operatorQueue.length) {
          this.enqueue()
        }
        else {
          this.updating = false
        }
      }
    }
  }

  public addBuffer(buffer: Uint8Array, callback?: () => void) {

    if (!buffer) {
      if (callback) {
        callback()
      }
      return
    }

    this.operatorQueue.push({
      operator: Operator.ADD,
      buffer,
      callback
    })

    if (!this.updating) {
      this.enqueue()
    }
  }

  public insertEnqueueCallback(callback: () => void) {
    this.operatorQueue.push({
      operator: Operator.CALLBACK,
      callback
    })

    if (!this.updating) {
      this.enqueue()
    }
  }

  public updateTimestampOffset(timestampOffset: number, callback?: () => void) {

    this.operatorQueue.push({
      operator: Operator.UPDATE_TIMESTAMP_OFFSET,
      timestampOffset,
      callback
    })

    if (!this.updating) {
      this.enqueue()
    }
  }

  public removeBuffer(time: number, callback?: () => void) {

    if (this.ending) {
      return
    }

    time = Math.floor(time)

    if (time - this.lastRemoveTime < this.options.mediaBufferMax << 1) {
      return
    }

    this.operatorQueue.push({
      operator: Operator.REMOVE,
      start: this.lastRemoveTime,
      end: time - this.options.mediaBufferMax,
      callback
    })

    if (!this.updating) {
      this.enqueue()
    }

    this.lastRemoveTime = time - this.options.mediaBufferMax
  }

  public removeAllBuffer(callback?: () => void) {
    if (this.sourceBuffer.buffered.length) {
      this.operatorQueue.push({
        operator: Operator.REMOVE,
        start: this.sourceBuffer.buffered.start(0),
        end: this.sourceBuffer.buffered.end(this.sourceBuffer.buffered.length - 1),
        callback
      })

      if (!this.updating) {
        this.enqueue()
      }
    }
    else if (callback) {
      callback()
    }
  }

  public end() {
    this.ending = true
    if (!this.updating && !this.operatorQueue.length) {
      if (this.onEnded) {
        this.onEnded()
      }
    }
  }

  public hasEnded() {
    return this.ending && !this.updating && !this.operatorQueue.length
  }

  public stop() {
    if (this.sourceBuffer) {
      try {
        this.sourceBuffer.abort()
        this.updating = false
      }
      catch (error) {}
      try {
        if (this.sourceBuffer.buffered.length) {
          if (!this.updating) {
            this.sourceBuffer.remove(this.sourceBuffer.buffered.start(0), this.sourceBuffer.buffered.end(this.sourceBuffer.buffered.length - 1))
            this.updating = true
          }
          else {
            this.operatorQueue.push({
              operator: Operator.REMOVE,
              start: this.sourceBuffer.buffered.start(0),
              end: this.sourceBuffer.buffered.end(this.sourceBuffer.buffered.length - 1)
            })
          }
        }
        if (this.paddingCallback) {
          this.paddingCallback()
          this.paddingCallback = null
        }
      }
      catch (error) {}
    }
  }

  public reset() {
    this.stop()
    this.operatorQueue.length = 0
    this.ending = false
  }

  public isPaused() {
    return !this.updating && this.operatorQueue.length
  }

  public getQueueLength() {
    return this.operatorQueue.length
  }

  private bufferedRanges() {
    try {
      return this.sourceBuffer?.buffered
    }
    catch (error) {
      // Reading buffered on a detached SourceBuffer throws before sourceclose arrives.
      if (error instanceof DOMException && error.name === 'InvalidStateError') {
        return null
      }
      throw error
    }
  }

  public getBufferedTime() {
    const ranges = this.bufferedRanges()
    return ranges?.length ? ranges.end(ranges.length - 1) - ranges.start(0) : 0
  }

  public getBufferedStart() {
    const ranges = this.bufferedRanges()
    return ranges?.length ? ranges.start(0) : 0
  }

  public getBufferedEnd() {
    const ranges = this.bufferedRanges()
    return ranges?.length ? ranges.end(ranges.length - 1) : 0
  }

  public getBufferedDuration(currentTime: number) {
    const ranges = this.bufferedRanges()
    return ranges ? contiguousBufferedTime(ranges, currentTime) : 0
  }

  public getSourceBuffer() {
    return this.sourceBuffer
  }

  public setMediaBufferMax(max: number) {
    this.options.mediaBufferMax = max
  }

  public getMediaBufferMax() {
    return this.options.mediaBufferMax
  }

  public destroy() {
    this.sourceBuffer?.removeEventListener('bufferedchange', this.bufferedChange)
    this.onBufferEvicted = undefined
    this.onEnded = undefined
    this.stop()
    this.operatorQueue = null
    if (this.sourceBuffer) {
      this.sourceBuffer.onupdateend = this.sourceBuffer.onerror = null
      this.sourceBuffer = null
    }
  }
}
