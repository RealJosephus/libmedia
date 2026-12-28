import type { AVIFormatContext } from '../AVFormatContext'
import IFormat from './IFormat'
import { mapSafeUint8Array } from '@libmedia/cheap'
import { AVFormat, AVSeekFlags, AVMediaType, AVCodecID, AVPacketFlags, type AVPacket, type AVStream,
  avMalloc, addAVPacketData, errorType } from '@libmedia/avutil'
import { dts } from '@libmedia/avutil/internal'
import { IOError } from '@libmedia/common/io'

// A DTS core file carries one access unit per frame. Keep sparse sample offsets for VBR seeks.
export default class IDtsFormat extends IFormat {
  public type = AVFormat.DTS
  private pts = 0n
  private size = 0n
  private positions: { pts: bigint, pos: bigint }[] = [{ pts: 0n, pos: 0n }]

  public init(ctx: AVIFormatContext) {
    ctx.ioReader.setEndian(true)
  }

  private async header(ctx: AVIFormatContext) {
    const data = (await ctx.ioReader.peekBuffer(16)).slice()
    if (data[0] === 0xfe && data[1] === 0x7f) {
      for (let i = 0; i < data.length; i += 2) {
        const first = data[i]
        data[i] = data[i + 1]
        data[i + 1] = first
      }
    }
    const header = dts.parseHeader(data)
    if (header === -1 || !header.sampleRate || !header.channels) {
      return
    }
    const bytes = 1 + ((data[5] & 3) << 12 | data[6] << 4 | data[7] >>> 4)
    if (bytes < 96 || ctx.ioReader.getPos() + BigInt(bytes) > this.size) {
      return
    }
    return { bytes, samples: header.sampleBlock * dts.DTS_PCMBLOCK_SAMPLES, rate: header.sampleRate, channels: header.channels }
  }

  public async readHeader(ctx: AVIFormatContext) {
    this.size = await ctx.ioReader.fileSize()
    const frame = await this.header(ctx)
    if (!frame) {
      return errorType.DATA_INVALID
    }
    const stream = ctx.createStream()
    stream.codecpar.codecType = AVMediaType.AVMEDIA_TYPE_AUDIO
    stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_DTS
    stream.codecpar.sampleRate = frame.rate
    stream.codecpar.chLayout.nbChannels = frame.channels
    stream.timeBase.num = 1
    stream.timeBase.den = frame.rate
    stream.startTime = 0n
    stream.duration = this.size * BigInt(frame.samples) / BigInt(frame.bytes)
    return 0
  }

  private remember(pos: bigint, rate: number) {
    const last = this.positions[this.positions.length - 1]
    if (this.pts >= last.pts + BigInt(rate)) {
      this.positions.push({ pts: this.pts, pos })
    }
  }

  public async readAVPacket(ctx: AVIFormatContext, packet: pointer<AVPacket>) {
    const pos = ctx.ioReader.getPos()
    if (pos === this.size) {
      return IOError.END
    }
    const frame = await this.header(ctx)
    if (!frame) {
      return errorType.DATA_INVALID
    }
    const stream = ctx.streams[0]
    this.remember(pos, frame.rate)
    const data: pointer<uint8> = avMalloc(frame.bytes)
    addAVPacketData(packet, data, frame.bytes)
    await ctx.ioReader.readBuffer(frame.bytes, mapSafeUint8Array(data, frame.bytes))
    packet.streamIndex = stream.index
    packet.pos = pos
    packet.dts = packet.pts = this.pts
    packet.duration = BigInt(frame.samples)
    packet.timeBase.num = 1
    packet.timeBase.den = frame.rate
    packet.flags |= AVPacketFlags.AV_PKT_FLAG_KEY
    this.pts += packet.duration
    return 0
  }

  public async seek(ctx: AVIFormatContext, stream: AVStream, timestamp: int64, flags: int32) {
    if (flags & AVSeekFlags.BYTE) {
      return BigInt(errorType.FORMAT_NOT_SUPPORT)
    }
    const previous = ctx.ioReader.getPos()
    let index = this.positions.length - 1
    while (index > 0 && this.positions[index].pts > timestamp) {
      index--
    }
    const start = this.positions[index]
    await ctx.ioReader.seek(start.pos)
    this.pts = start.pts
    while (this.pts < timestamp && ctx.ioReader.getPos() < this.size) {
      const frame = await this.header(ctx)
      if (!frame) {
        return BigInt(errorType.DATA_INVALID)
      }
      if (this.pts + BigInt(frame.samples) > timestamp) {
        break
      }
      this.remember(ctx.ioReader.getPos(), frame.rate)
      await ctx.ioReader.skip(frame.bytes)
      this.pts += BigInt(frame.samples)
    }
    return previous
  }

  public getAnalyzeStreamsCount() {
    return 1
  }
}
