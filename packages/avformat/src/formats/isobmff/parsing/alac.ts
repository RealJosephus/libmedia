// SPDX-License-Identifier: LGPL-3.0-or-later

import type { IOReader } from '@libmedia/common/io'
import { memcpyFromUint8Array } from '@libmedia/cheap'
import { avFree, avMalloc, AVCodecID, AVPacketSideDataType, type AVStream } from '@libmedia/avutil'
import type { Atom, IsobmffContext } from '../type'
import { alacDecoderConfig } from '../../isom/alac'

export default async function read(reader: IOReader, stream: AVStream, atom: Atom, context: IsobmffContext) {
  if (atom.size < 28) {
    await reader.skip(atom.size)
    return
  }
  if (await reader.readUint32() !== 0) {
    await reader.skip(atom.size - 4)
    return
  }
  const cookie = await reader.readBuffer(atom.size - 4)
  const config = alacDecoderConfig(cookie)
  stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_ALAC
  if (context.foundMoov) {
    stream.sideData[AVPacketSideDataType.AV_PKT_DATA_NEW_EXTRADATA] = config
    return
  }
  const data: pointer<uint8> = avMalloc(config.length)
  memcpyFromUint8Array(data, config.length, config)
  if (stream.codecpar.extradata) {
    avFree(stream.codecpar.extradata)
  }
  stream.codecpar.extradata = data
  stream.codecpar.extradataSize = config.length
  const view = new DataView(cookie.buffer, cookie.byteOffset, cookie.byteLength)
  stream.codecpar.frameSize = view.getUint32(0)
  stream.codecpar.bitsPerRawSample = cookie[5]
  stream.codecpar.chLayout.nbChannels = cookie[9]
  stream.codecpar.sampleRate = view.getUint32(20)
}
