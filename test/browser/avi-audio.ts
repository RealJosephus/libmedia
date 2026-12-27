import { IOError, IOReader } from '@libmedia/common/io'
import { IOFlags, createAVPacket, destroyAVPacket, getAVPacketData, unrefAVPacket, type AVPacket } from '@libmedia/avutil'
import IAviFormat from '@libmedia/avformat/IAviFormat'
import IMpegtsFormat from '@libmedia/avformat/IMpegtsFormat'
import IWavFormat from '@libmedia/avformat/IWavFormat'
import { createAVIFormatContext } from '../../packages/avformat/src/AVFormatContext'
import type { AVIStreamContext } from '../../packages/avformat/src/formats/avi/type'

function open(bytes: Uint8Array, format: IAviFormat | IMpegtsFormat | IWavFormat, end: IOError = IOError.END) {
  const ctx = createAVIFormatContext()
  const io = new IOReader(4096)
  let cursor = 0
  io.onFlush = buffer => {
    if (cursor >= bytes.length) return end
    const n = Math.min(buffer.length, bytes.length - cursor)
    buffer.set(bytes.subarray(cursor, cursor + n))
    cursor += n
    return n
  }
  io.onSize = () => BigInt(bytes.length)
  io.onSeek = pos => {
    cursor = Number(pos)
    return 0
  }
  io.flags = IOFlags.SEEKABLE
  ctx.ioReader = io
  ctx.iformat = format
  format.init(ctx)
  return ctx
}

function describe(packet: pointer<AVPacket>) {
  return {
    dts: Number(packet.dts),
    pts: Number(packet.pts),
    duration: Number(packet.duration),
    stream: packet.streamIndex,
    data: Array.from(getAVPacketData(packet))
  }
}

async function avi(input: number[]) {
  const format = new IAviFormat()
  const ctx = open(Uint8Array.from(input), format)
  const packet = createAVPacket()
  async function read() {
    const status = await format.readAVPacket(ctx, packet)
    if (status !== 0) throw new Error('AVI packet error ' + status)
    const frames = [describe(packet)]
    unrefAVPacket(packet)
    for (const extra of ctx.interval.packetBuffer.splice(0)) {
      frames.push(describe(extra))
      destroyAVPacket(extra)
    }
    return frames
  }
  try {
    const status = await format.readHeader(ctx)
    if (status !== 0) throw new Error('AVI header error ' + status)
    const stream = ctx.streams[0]
    const tag = stream.codecpar.codecTag
    const before = await read()
    // Load the deferred index only after consuming data. Restoring the EOF
    // position while parsing it must not request one more read at EOF.
    await ctx.ioReader.seek(BigInt(input.length), true, false)
    const previous = await format.seek(ctx, stream, 0n, 0)
    if (previous !== BigInt(input.length)) throw new Error('AVI seek error ' + previous)
    const index = (stream.privData as AVIStreamContext).samples.map(sample => Number(sample.dts))
    return { tag, before, index, after: await read() }
  }
  finally {
    destroyAVPacket(packet)
    await ctx.destroy()
  }
}

async function wav(input: number[]) {
  const format = new IWavFormat()
  const ctx = open(Uint8Array.from(input), format)
  const packet = createAVPacket()
  try {
    const status = await format.readHeader(ctx)
    if (status < 0) return { status }
    const stream = ctx.streams[0]
    if (await format.readAVPacket(ctx, packet) !== 0) throw new Error('WAV packet error')
    return {
      status,
      validBits: stream.codecpar.bitsPerRawSample,
      codedBits: stream.codecpar.bitsPerCodedSample,
      channels: stream.codecpar.chLayout.nbChannels,
      duration: Number(stream.duration),
      packet: describe(packet)
    }
  }
  finally {
    destroyAVPacket(packet)
    await ctx.destroy()
  }
}

async function seek(input: number[]) {
  const format = new IAviFormat()
  const ctx = open(Uint8Array.from(input), format)
  const packet = createAVPacket()
  try {
    if (await format.readHeader(ctx) !== 0) throw new Error('AVI multi-track header error')
    format.setSubtitleDelays([[2, 0], [3, 30]])
    const previous = await format.seek(ctx, ctx.streams[0], 3n, 0)
    if (previous < 0n) throw new Error('AVI multi-track seek error ' + previous)
    const result = []
    for (let i = 0; i < 4; i++) {
      if (await format.readAVPacket(ctx, packet) !== 0) throw new Error('AVI packet error at ' + i)
      result.push(describe(packet))
      unrefAVPacket(packet)
    }
    return result
  }
  finally {
    destroyAVPacket(packet)
    await ctx.destroy()
  }
}

async function sync(input: number[], size: number, interrupted: boolean) {
  const format = new IMpegtsFormat()
  const ctx = open(Uint8Array.from(input), format, interrupted ? IOError.NETWORK_ERROR : IOError.END)
  try {
    format['context'].tsPacketSize = size
    await format['syncTSPacket'](ctx, false)
    return Number(ctx.ioReader.getPos())
  }
  finally {
    await ctx.destroy()
  }
}

export default { avi, wav, seek, sync }
