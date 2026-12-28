/*
 * libmedia PGS display sets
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


export const PGSCompositionState = { NORMAL: 0, ACQUISITION_POINT: 0x40, EPOCH_START: 0x80 } as const
export const PGSSegmentType = {
  PALETTE_DEFINITION: 0x14,
  OBJECT_DEFINITION: 0x15,
  PRESENTATION_COMPOSITION: 0x16,
  WINDOW_DEFINITION: 0x17,
  END: 0x80
} as const

interface Region {
  x: number
  y: number
  width: number
  height: number
}

interface CompositionObject {
  id: number
  window: number
  x: number
  y: number
  forced: boolean
  crop?: Region
}

interface Bitmap {
  width: number
  height: number
  data: Uint8Array
}

interface Fragment {
  version: number
  width: number
  height: number
  remaining: number
  chunks: Uint8Array[]
}

export interface PGSTiming {
  pts: bigint
  duration: bigint
  timeBase: { num: number, den: number }
}

export interface PGSRect extends Bitmap {
  x: number
  y: number
  forced: boolean
  cropX: number
  cropY: number
  cropWidth: number
  cropHeight: number
  palette: Uint32Array
}

export interface PGSDisplaySet extends PGSTiming {
  width: number
  height: number
  rects: PGSRect[]
}

const MAX_PIXELS = 4096 * 2160
const MAX_BYTES = 4 * 1024 * 1024

type Emit = (display: PGSDisplaySet) => boolean | void

function u16(bytes: Uint8Array, offset: number) {
  return bytes[offset] * 256 + bytes[offset + 1]
}

function region(bytes: Uint8Array, offset: number): Region {
  return { x: u16(bytes, offset), y: u16(bytes, offset + 2), width: u16(bytes, offset + 4), height: u16(bytes, offset + 6) }
}

function validSize(width: number, height: number) {
  return width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= MAX_PIXELS
}

function paletteEntries(bytes: Uint8Array, previous: Uint32Array | undefined, hd: boolean) {
  // Entries are studio range Y, Cr, Cb, A. Sparse updates must not mutate
  // a palette referenced by a previous display that is still in the queue.
  const table = previous ? previous.slice() : new Uint32Array(256)
  const rgba = new Uint8ClampedArray(table.buffer)
  for (let i = 2; i < bytes.length; i += 5) {
    const pos = bytes[i] * 4
    const y = (bytes[i + 1] - 16) * 255 / 219
    const cr = (bytes[i + 2] - 128) * 255 / 224
    const cb = (bytes[i + 3] - 128) * 255 / 224
    rgba[pos] = y + (hd ? 1.5748 : 1.402) * cr
    rgba[pos + 1] = y - (hd ? 0.187324 : 0.344136) * cb - (hd ? 0.468124 : 0.714136) * cr
    rgba[pos + 2] = y + (hd ? 1.8556 : 1.772) * cb
    rgba[pos + 3] = bytes[i + 4]
  }
  return table
}

/** One instance per track. Packets may split an ODS, a segment header or
 * the entire display set (notably PES). Only END commits staged state. */
export default class PGSDisplaySets {
  private objects = new Map<number, Bitmap>()
  private palettes = new Map<number, Uint32Array>()
  private windows = new Map<number, Region>()
  private active: CompositionObject[] = []
  private pending?: {
    timing: PGSTiming
    width: number
    height: number
    palette: number
    refs: CompositionObject[]
    objects: Map<number, Bitmap>
    palettes: Map<number, Uint32Array>
    windows: Map<number, Region>
    fragments: Map<number, Fragment>
    bytes: number
    count: number
  }
  private segment = new Uint8Array(3 + 0xffff)
  private length = 0
  private time: PGSTiming

  push(packet: Uint8Array, timing: PGSTiming, emit: Emit) {
    if (packet.length > MAX_BYTES) {
      this.pending = undefined
      this.length = 0
      return
    }
    if (this.length && packet.length >= 17 && packet[0] === PGSSegmentType.PRESENTATION_COMPOSITION
      && u16(packet, 1) >= 11 && u16(packet, 1) + 6 <= packet.length
      && validSize(u16(packet, 3), u16(packet, 5))
      && packet[packet.length - 3] === PGSSegmentType.END && !u16(packet, packet.length - 2)) {
      // A broken segment length must not swallow a subsequent, independently
      // framed display set. Ordinary split headers and object data continue.
      this.length = 0
      this.pending = undefined
    }
    let at = 0
    while (at < packet.length) {
      if (!this.length) {
        this.time = timing
      }
      if (this.length < 3) {
        const take = Math.min(3 - this.length, packet.length - at)
        this.segment.set(packet.subarray(at, at + take), this.length)
        this.length += take
        at += take
        if (this.length < 3) {
          break
        }
      }
      const total = 3 + u16(this.segment, 1)
      const take = Math.min(total - this.length, packet.length - at)
      this.segment.set(packet.subarray(at, at + take), this.length)
      this.length += take
      at += take
      if (this.length !== total) {
        break
      }
      this.length = 0
      const type = this.segment[0]
      const bytes = this.segment.subarray(3, total)
      if (type === PGSSegmentType.PRESENTATION_COMPOSITION) {
        // A complete composition in a container without explicit END can
        // still be committed at the next PCS or at end of stream.
        if (this.pending && !this.pending.fragments.size) {
          this.finish(emit)
        }
        this.begin(bytes, this.time)
        continue
      }
      const set = this.pending
      if (!set) {
        continue
      }
      set.bytes += total
      if (set.bytes > MAX_BYTES || ++set.count > 8192) {
        this.pending = undefined
        continue
      }
      if (type === PGSSegmentType.END) {
        if (!bytes.length && !set.fragments.size) {
          this.finish(emit)
        }
        this.pending = undefined
      }
      else if (!this.apply(type, bytes)) {
        this.pending = undefined
      }
    }
  }

  flush(emit: Emit) {
    if (!this.length && this.pending && !this.pending.fragments.size) {
      this.finish(emit)
    }
    this.pending = undefined
    this.length = 0
  }

  /** Random access to one complete, unwrapped display. A display can span
   * several packets, but cannot borrow a missing END from the next index.
   * Direct subarrays avoid restaging a whole replay through the PES buffer. */
  readDisplay(data: Uint8Array, emit: Emit) {
    this.length = 0
    this.pending = undefined
    if (data.length < 17 || data.length > 16 * 1024 * 1024 || data[0] !== PGSSegmentType.PRESENTATION_COMPOSITION) {
      return
    }
    let pos = 3 + u16(data, 1)
    if (pos + 3 > data.length) {
      return
    }
    const set = this.begin(data.subarray(3, pos), { pts: 0n, duration: 0n, timeBase: { num: 1, den: 1000 } })
    if (!set) {
      return
    }
    try {
      while (pos + 3 <= data.length && ++set.count <= 8192) {
        const type = data[pos]
        const length = u16(data, pos + 1)
        pos += 3
        if (type === PGSSegmentType.END) {
          if (!length && pos === data.length && !set.fragments.size) {
            this.finish(emit)
          }
          return
        }
        if (pos + length > data.length || !this.apply(type, data.subarray(pos, pos + length))) {
          return
        }
        pos += length
      }
    }
    finally {
      this.pending = undefined
    }
  }

  private begin(bytes: Uint8Array, timing: PGSTiming) {
    this.pending = undefined
    if (bytes.length < 11) {
      return
    }
    const width = u16(bytes, 0), height = u16(bytes, 2)
    if (!validSize(width, height) || bytes[10] > 64) {
      return
    }
    if ((bytes[7] & 0xc0) !== PGSCompositionState.NORMAL) {
      this.objects.clear()
      this.palettes.clear()
      this.windows.clear()
      this.active = []
    }
    const refs: CompositionObject[] = []
    let pos = 11
    for (let i = 0; i < bytes[10]; i++) {
      if (pos + 8 > bytes.length) {
        return
      }
      const flags = bytes[pos + 3]
      const ref: CompositionObject = {
        id: u16(bytes, pos), window: bytes[pos + 2], forced: !!(flags & 0x40),
        x: u16(bytes, pos + 4), y: u16(bytes, pos + 6)
      }
      pos += 8
      if (flags & 0x80) {
        if (pos + 8 > bytes.length) {
          return
        }
        ref.crop = region(bytes, pos)
        pos += 8
      }
      refs.push(ref)
    }
    if (pos !== bytes.length) {
      return
    }
    this.pending = {
      timing, width, height, palette: bytes[9],
      refs: !refs.length && (bytes[8] & 0x80) ? this.active : refs,
      objects: new Map(this.objects), windows: new Map(this.windows), palettes: new Map(this.palettes),
      fragments: new Map(), bytes: bytes.length + 3, count: 1
    }
    return this.pending
  }

  private apply(type: number, bytes: Uint8Array) {
    const set = this.pending!
    if (type === PGSSegmentType.WINDOW_DEFINITION) {
      if (1 + bytes[0] * 9 !== bytes.length) {
        return false
      }
      for (let pos = 1; pos < bytes.length; pos += 9) {
        set.windows.set(bytes[pos], region(bytes, pos + 1))
      }
      return true
    }
    if (type === PGSSegmentType.PALETTE_DEFINITION) {
      if (bytes.length < 2 || (bytes.length - 2) % 5) {
        return false
      }
      const id = bytes[0]
      set.palettes.set(id, paletteEntries(bytes, set.palettes.get(id), set.height > 576))
      return true
    }
    if (type !== PGSSegmentType.OBJECT_DEFINITION || bytes.length < 4) {
      return false
    }
    const id = u16(bytes, 0), version = bytes[2], flags = bytes[3]
    let start = 4
    if (flags & 0x80) {
      if (bytes.length < 11 || set.fragments.has(id)) {
        return false
      }
      const width = u16(bytes, 7), height = u16(bytes, 9)
      const remaining = bytes[4] * 65536 + u16(bytes, 5) - 4
      if (!validSize(width, height) || remaining < 1 || remaining > MAX_BYTES) {
        return false
      }
      set.fragments.set(id, { width, height, version, remaining, chunks: [] })
      start = 11
    }
    const fragment = set.fragments.get(id)
    if (!fragment || fragment.version !== version) {
      return false
    }
    fragment.remaining -= bytes.length - start
    if (fragment.remaining < 0 || !!(flags & 0x40) !== (fragment.remaining === 0)) {
      return false
    }
    fragment.chunks.push(bytes.slice(start))
    if (flags & 0x40) {
      const { width, height, chunks } = fragment
      let data = chunks[0]
      if (chunks.length > 1) {
        data = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0))
        let pos = 0
        for (const chunk of chunks) {
          data.set(chunk, pos)
          pos += chunk.length
        }
      }
      set.objects.set(id, { width, height, data })
      set.fragments.delete(id)
      if (set.objects.size > 256) {
        return false
      }
    }
    return true
  }

  private finish(emit: Emit) {
    const set = this.pending!
    let bytes = 0
    for (const object of set.objects.values()) {
      bytes += object.data.length
    }
    if (bytes > 16 * 1024 * 1024) {
      return
    }
    const palette = set.palettes.get(set.palette)
    const rects: PGSRect[] = []
    let pixels = 0
    for (const ref of set.refs) {
      const bitmap = set.objects.get(ref.id)
      if (!bitmap || !palette) {
        return
      }
      const window = set.windows.get(ref.window) ?? { x: 0, y: 0, width: set.width, height: set.height }
      const crop = ref.crop ?? { x: 0, y: 0, width: bitmap.width, height: bitmap.height }
      const x = Math.max(ref.x, window.x), y = Math.max(ref.y, window.y)
      const cropX = crop.x + x - ref.x, cropY = crop.y + y - ref.y
      const cropWidth = Math.min(bitmap.width - cropX, crop.x + crop.width - cropX, set.width - x, window.x + window.width - x)
      const cropHeight = Math.min(bitmap.height - cropY, crop.y + crop.height - cropY, set.height - y, window.y + window.height - y)
      if (cropWidth <= 0 || cropHeight <= 0) {
        continue
      }
      pixels += bitmap.width * bitmap.height
      if (pixels > MAX_PIXELS) {
        return
      }
      rects.push({ ...bitmap, palette, x, y, cropX, cropY, cropWidth, cropHeight, forced: ref.forced })
    }
    if (emit({ ...set.timing, width: set.width, height: set.height, rects }) === false) {
      return
    }
    this.active = set.refs
    this.objects = set.objects
    this.palettes = set.palettes
    this.windows = set.windows
  }
}
