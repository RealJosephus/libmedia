import type { IOWriterSync } from '@libmedia/common/io'
import {
  AVContentLightMetadata, AVMasteringDisplayMetadata, AVPacketSideDataType, avQ2D, getSideData, type AVStream
} from '@libmedia/avutil'
import { BoxType } from '../boxType'
import { writeMasteringDisplay } from '../staticHdr'

export default function writeStaticHdr(writer: IOWriterSync, stream: AVStream) {
  const sideData = addressof(stream.codecpar.codedSideData)
  const count = addressof(stream.codecpar.nbCodedSideData)
  const content = getSideData(sideData, count, AVPacketSideDataType.AV_PKT_DATA_CONTENT_LIGHT_LEVEL)
  if (content && content.size >= sizeof(AVContentLightMetadata)) {
    const data = reinterpret_cast<pointer<AVContentLightMetadata>>(content.data)
    writer.writeUint32(12)
    writer.writeString(BoxType.CLLI)
    writer.writeUint16(data.maxCLL)
    writer.writeUint16(data.maxFALL)
  }
  const mastering = getSideData(sideData, count, AVPacketSideDataType.AV_PKT_DATA_MASTERING_DISPLAY_METADATA)
  if (mastering && mastering.size >= sizeof(AVMasteringDisplayMetadata)) {
    const data = reinterpret_cast<pointer<AVMasteringDisplayMetadata>>(mastering.data)
    if (data.hasPrimaries && data.hasLuminance) {
      const primary = (i: number): [number, number] => [avQ2D(data.displayPrimaries[i][0]), avQ2D(data.displayPrimaries[i][1])]
      writer.writeUint32(32)
      writer.writeString(BoxType.MDCV)
      writer.writeBuffer(writeMasteringDisplay({
        primaries: [primary(0), primary(1), primary(2)], whitePoint: [avQ2D(data.whitePoint[0]), avQ2D(data.whitePoint[1])],
        maxLuminance: avQ2D(data.maxLuminance), minLuminance: avQ2D(data.minLuminance)
      }))
    }
  }
}
