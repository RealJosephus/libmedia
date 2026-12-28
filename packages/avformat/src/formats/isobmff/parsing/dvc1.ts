/*
 * libmedia mp4 dvc1 box parser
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

import type { Atom, IsobmffContext } from '../type'
import { type IOReader } from '@libmedia/common/io'
import { memcpyFromUint8Array } from '@libmedia/cheap'
import { readVC1DecoderConfig } from '../../isom/vc1'
import { avFree, avMalloc, AVCodecID, AVPacketSideDataType, type AVStream } from '@libmedia/avutil'

export default async function read(ioReader: IOReader, stream: AVStream, atom: Atom, isobmffContext: IsobmffContext) {

  const extradata = await readVC1DecoderConfig(ioReader, atom.size)
  if (!extradata) {
    return
  }
  stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_VC1
  if (isobmffContext.foundMoov) {
    stream.sideData[AVPacketSideDataType.AV_PKT_DATA_NEW_EXTRADATA] = extradata
    return
  }
  const data: pointer<uint8> = avMalloc(extradata.length)
  memcpyFromUint8Array(data, extradata.length, extradata)
  if (stream.codecpar.extradata) {
    avFree(stream.codecpar.extradata)
  }
  stream.codecpar.extradata = data
  stream.codecpar.extradataSize = extradata.length
}
