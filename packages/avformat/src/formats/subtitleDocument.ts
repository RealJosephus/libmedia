import type { AVIFormatContext } from '../AVFormatContext'
import { IOError } from '@libmedia/common/io'
import { memcpyFromUint8Array } from '@libmedia/cheap'
import { addAVPacketSideData, type AVPacket, AVPacketSideDataType, avMalloc } from '@libmedia/avutil'

/** One DASH resource, including comments and CDATA that look like XML
 * closing tags. The first read of the next resource sets the upper bound. */
export async function readSubtitleDocument(
  context: AVIFormatContext,
  segment: ReturnType<NonNullable<AVIFormatContext['subtitleSegmentAt']>>
) {
  const reader = context.ioReader
  const chunks: Uint8Array[] = []
  let size = 0
  while (segment?.until == null || reader.getPos() < segment.until) {
    if (!reader.remainingLength()) {
      try {
        await reader.flush(1)
      }
      catch (error) {
        if (size && reader.error === IOError.END) {
          break
        }
        throw error
      }
    }
    const length = segment?.until == null ? reader.remainingLength()
      : Math.min(reader.remainingLength(), Number(segment.until - reader.getPos()))
    if (length <= 0) {
      break
    }
    size += length
    if (size > 16 * 1024 * 1024) {
      throw Error('Oversized subtitle document')
    }
    chunks.push(await reader.readBuffer(length))
  }
  if (!size) {
    throw Error('Empty subtitle document')
  }
  const result = new Uint8Array(size)
  let index = 0
  for (const chunk of chunks) {
    result.set(chunk, index)
    index += chunk.length
  }
  return result
}

export function mapDocumentTime(packet: pointer<AVPacket>, offset: number) {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigInt64(0, BigInt(offset))
  const data: pointer<uint8> = avMalloc(bytes.length)
  memcpyFromUint8Array(data, bytes.length, bytes)
  addAVPacketSideData(packet, AVPacketSideDataType.AV_PKT_DATA_SUBTITLE_TIMELINE, data, bytes.length)
}
