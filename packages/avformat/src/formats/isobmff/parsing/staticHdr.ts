import type { IOReader } from '@libmedia/common/io'
import {
  AVContentLightMetadata, AVMasteringDisplayMetadata, AVPacketSideDataType, addSideData, avD2Q, avMallocz, avReduce,
  type AVRational, type AVStream
} from '@libmedia/avutil'
import type { Atom } from '../type'
import { readMasteringDisplay } from '../staticHdr'

function setRational(target: pointer<AVRational>, value: number, scale: number) {
  let rational = { num: Math.round(value * scale), den: scale }
  avReduce(rational)
  if (rational.num > 0x7fffffff) {
    rational = avD2Q(value, 0x7fffffff)
  }
  target.num = rational.num
  target.den = rational.den
}

export async function readMdcv(reader: IOReader, stream: AVStream, atom: Atom) {
  if (atom.size < 24) {
    await reader.skip(atom.size)
    return
  }
  const display = readMasteringDisplay(await reader.readBuffer(24))
  await reader.skip(atom.size - 24)
  const data: pointer<AVMasteringDisplayMetadata> = avMallocz(sizeof(AVMasteringDisplayMetadata))
  for (let i = 0; i < 3; i++) {
    setRational(addressof(data.displayPrimaries[i][0]), display.primaries[i][0], 50000)
    setRational(addressof(data.displayPrimaries[i][1]), display.primaries[i][1], 50000)
  }
  setRational(addressof(data.whitePoint[0]), display.whitePoint[0], 50000)
  setRational(addressof(data.whitePoint[1]), display.whitePoint[1], 50000)
  setRational(addressof(data.maxLuminance), display.maxLuminance, 10000)
  setRational(addressof(data.minLuminance), display.minLuminance, 10000)
  data.hasPrimaries = 1
  data.hasLuminance = 1
  addSideData(
    addressof(stream.codecpar.codedSideData), addressof(stream.codecpar.nbCodedSideData),
    AVPacketSideDataType.AV_PKT_DATA_MASTERING_DISPLAY_METADATA, data, sizeof(AVMasteringDisplayMetadata)
  )
}

export async function readClli(reader: IOReader, stream: AVStream, atom: Atom) {
  if (atom.size < 4) {
    await reader.skip(atom.size)
    return
  }
  const maxCLL = await reader.readUint16()
  const maxFALL = await reader.readUint16()
  await reader.skip(atom.size - 4)
  const data: pointer<AVContentLightMetadata> = avMallocz(sizeof(AVContentLightMetadata))
  data.maxCLL = maxCLL
  data.maxFALL = maxFALL
  addSideData(
    addressof(stream.codecpar.codedSideData), addressof(stream.codecpar.nbCodedSideData),
    AVPacketSideDataType.AV_PKT_DATA_CONTENT_LIGHT_LEVEL, data, sizeof(AVContentLightMetadata)
  )
}
