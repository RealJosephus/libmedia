/*
 * libmedia mp4 stsd box parser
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

import type { Atom, IsobmffContext, IsobmffStreamContext } from '../type'
import mktag from '../../../function/mktag'
import mktagle from '../../../function/mktagle'
import digital2Tag from '../../../function/digital2Tag'
import { BoxType, ContainerBoxs } from '../boxType'
import { IsomVideoTags, IsomAudioTags, IsomSubtitleTags } from '../../isom/tags'

import { logger } from '@libmedia/common'
import { type IOReader } from '@libmedia/common/io'
import { AVMediaType, AVCodecID, type AVStream, AVStreamMetadataKey, avFree, avMalloc } from '@libmedia/avutil'
import { mapSafeUint8Array } from '@libmedia/cheap'

import avcc from './avcc'
import hvcc from './hvcc'
import vvcc from './vvcc'
import vpcc from './vpcc'
import av1c from './av1c'
import esds from './esds'
import wave from './wave'
import dfla from './dfla'
import alac from './alac'
import dops from './dops'
import colr from './colr'
import pcmc from './pcmc'

import ac3 from './dac3'
import eac3 from './dec3'

export default async function read(ioReader: IOReader, stream: AVStream, atom: Atom, isobmffContext: IsobmffContext) {
  const now = ioReader.getPos()

  // version
  const version = await ioReader.readUint8()
  // flags
  await ioReader.skip(3)

  const streamContext = stream.privData as IsobmffStreamContext

  const entryCount = await ioReader.readUint32()

  for (let i = 0; i < entryCount; i++) {
    const size = await ioReader.readUint32()
    const type = await ioReader.readUint32()
    const endPos = ioReader.getPos() + static_cast<int64>(size - 8)

    const tag = mktagle(digital2Tag(type))
    stream.codecpar.codecId = IsomVideoTags[tag]
      || IsomAudioTags[tag]
      || IsomSubtitleTags[tag]
      || AVCodecID.AV_CODEC_ID_NONE
    if (stream.codecpar.codecId === AVCodecID.AV_CODEC_ID_HEVC) {
      stream.codecpar.codecTag = type
    }

    streamContext.format = type

    if (size === 0) {
      logger.warn('stsd entry invalid box size 0, skip')
      await ioReader.skip(Number(endPos - ioReader.getPos()))
      break
    }

    if (size >= 16) {
      // reserved
      await ioReader.skip(6)

      // referenceIndex uin16
      await ioReader.skip(2)
    }
    else if (size <= 7) {
      logger.fatal(`invalid size: ${size} in stsd`)
    }

    if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_VIDEO) {
      // version
      await ioReader.skip(2)
      // revision level
      await ioReader.skip(2)
      // vendor
      stream.metadata[AVStreamMetadataKey.VENDOR_ID] = await ioReader.readString(4)
      // temporal quality
      await ioReader.skip(4)
      // spatial quality
      await ioReader.skip(4)

      stream.codecpar.width = await ioReader.readUint16()
      stream.codecpar.height = await ioReader.readUint16()

      // horizresolution uin32
      await ioReader.skip(4)
      // vertresolution uin32
      await ioReader.skip(4)

      // data size = 0 uin32
      await ioReader.skip(4)

      // frames per samples = 1 uin16
      await ioReader.skip(2)

      let len = await ioReader.readUint8()
      if (len > 31) {
        len = 31
      }
      stream.metadata[AVStreamMetadataKey.ENCODER] = await ioReader.readString(len)
      if (len < 31) {
        await ioReader.skip(31 - len)
      }

      // depth uin16
      await ioReader.skip(2)

      // Reserved
      await ioReader.skip(2)

      while (ioReader.getPos() < endPos) {
        const remaining = Number(endPos - ioReader.getPos())
        if (remaining < 8) {
          await ioReader.skip(remaining)
          break
        }
        const size = await ioReader.readUint32()
        const type = await ioReader.readUint32()

        if (size < 8 || size > remaining) {
          logger.warn('Invalid child box size in video sample entry')
          await ioReader.skip(Number(endPos - ioReader.getPos()))
          break
        }

        if (type === mktag(BoxType.AVCC)) {
          await avcc(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.HVCC)) {
          await hvcc(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.VVCC)) {
          await vvcc(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.AV1C)) {
          await av1c(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.VPCC)) {
          await vpcc(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.ESDS)) {
          await esds(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.WAVE)) {
          await wave(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.COLR)) {
          await colr(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else {
          if (isobmffContext.parsers && isobmffContext.parsers[type]) {
            await isobmffContext.parsers[type](
              ioReader,
              stream,
              {
                type,
                size: size - 8
              },
              isobmffContext
            )
          }
          else if (isobmffContext.parseOneBox && ContainerBoxs.some((boxType) => {
            return mktag(boxType) === type
          })) {
            await isobmffContext.parseOneBox(
              ioReader,
              stream,
              {
                type,
                size: size - 8
              },
              isobmffContext
            )
          }
          else {
            await ioReader.skip(Math.min(size - 8, Number(endPos - ioReader.getPos())))
          }
        }
      }
    }
    else if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_AUDIO) {
      // SoundDescription Version
      const subVersion = await ioReader.readUint16()

      // Revision level
      await ioReader.skip(2)

      stream.metadata[AVStreamMetadataKey.VENDOR_ID] = await ioReader.readString(4)

      stream.codecpar.chLayout.nbChannels = await ioReader.readUint16()
      stream.codecpar.bitsPerCodedSample = await ioReader.readUint16()
      if (type === mktag('sowt') && stream.codecpar.bitsPerCodedSample === 8) {
        stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_PCM_S8
      }

      streamContext.audioCid = await ioReader.readUint16()

      // packet size = 0 
      await ioReader.skip(2)

      // mlpa stores an integer sample rate instead of 16.16 fixed point.
      const sampleRate = await ioReader.readUint32()
      stream.codecpar.sampleRate = type === mktag('mlpa') ? sampleRate : sampleRate >>> 16

      if (!isobmffContext.isom || (version === 0 && subVersion > 0)) {
        if (subVersion === 1) {
          streamContext.samplesPerFrame = await ioReader.readUint32()
          // bytes per packet
          await ioReader.skip(4)

          streamContext.bytesPerFrame = await ioReader.readUint32()
          // bytes per sample
          await ioReader.skip(4)
        }
        else if (subVersion === 2) {
          // sizeof struct only
          await ioReader.skip(4)
          stream.codecpar.sampleRate = Number(await ioReader.readUint64())
          stream.codecpar.chLayout.nbChannels = await ioReader.readUint32()
          // always 0x7F000000
          await ioReader.skip(4)
          stream.codecpar.bitsPerCodedSample = await ioReader.readUint32()
          // lpcm format specific flag
          await ioReader.skip(4)
          streamContext.bytesPerFrame = await ioReader.readUint32()
          streamContext.samplesPerFrame = await ioReader.readUint32()
        }
      }

      while (ioReader.getPos() < endPos) {
        const remaining = Number(endPos - ioReader.getPos())
        if (remaining < 8) {
          await ioReader.skip(remaining)
          break
        }
        const size = await ioReader.readUint32()
        const type = await ioReader.readUint32()

        if (size < 8 || size > remaining) {
          logger.warn('Invalid child box size in audio sample entry')
          await ioReader.skip(Number(endPos - ioReader.getPos()))
          break
        }

        if (type === mktag(BoxType.ESDS)) {
          await esds(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.ALAC)) {
          await alac(ioReader, stream, { type, size: size - 8 }, isobmffContext)
        }
        else if (type === mktag(BoxType.DFLA)) {
          await dfla(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.DOPS)) {
          await dops(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.WAVE)) {
          await wave(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.DAC3)) {
          await ac3(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.DEC3)) {
          await eac3(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else if (type === mktag(BoxType.PCMC)) {
          await pcmc(
            ioReader,
            stream,
            {
              type,
              size: size - 8
            },
            isobmffContext
          )
        }
        else {
          if (isobmffContext.parsers && isobmffContext.parsers[type]) {
            await isobmffContext.parsers[type](
              ioReader,
              null,
              {
                type,
                size: size - 8
              },
              isobmffContext
            )
          }
          else if (isobmffContext.parseOneBox && ContainerBoxs.some((boxType) => {
            return mktag(boxType) === type
          })) {
            await isobmffContext.parseOneBox(
              ioReader,
              stream,
              {
                type,
                size: size - 8
              },
              isobmffContext
            )
          }
          else {
            await ioReader.skip(Math.min(size - 8, Number(endPos - ioReader.getPos())))
          }
        }
      }
    }
    else if (stream.codecpar.codecType === AVMediaType.AVMEDIA_TYPE_SUBTITLE) {
      if (type === mktag(BoxType.STPP)) {
        stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_TTML
      }
      else if (type === mktag(BoxType.WVTT)) {
        stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_WEBVTT
      }
      else if (type === mktag(BoxType.TX3G) || type === mktag(BoxType.TEXT)) {
        stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_MOV_TEXT
        if (type === mktag(BoxType.TX3G)) {
          const length = Number(endPos - ioReader.getPos())
          if (length < 30 || length > 1024 * 1024 || endPos > now + BigInt(atom.size)) {
            throw Error('Invalid tx3g sample description')
          }
          if (stream.codecpar.extradata) {
            avFree(stream.codecpar.extradata)
          }
          stream.codecpar.extradata = avMalloc(length)
          stream.codecpar.extradataSize = length
          await ioReader.readBuffer(length, mapSafeUint8Array(stream.codecpar.extradata, length))
          // The layout box uses the text track's own coordinate system,
          // including the translation from the track header matrix.
          stream.metadata.tx3g = {
            width: streamContext.width, height: streamContext.height,
            left: (streamContext.matrix?.[6] || 0) / 65536, top: (streamContext.matrix?.[7] || 0) / 65536
          }
        }
      }
      else if (type === mktag(BoxType.C608) || type === mktag(BoxType.C708)) {
        stream.metadata.captionSample = type === mktag(BoxType.C708) ? 'c708' : 'c608'
        stream.codecpar.codecId = AVCodecID.AV_CODEC_ID_EIA_608
      }
      await ioReader.skip(Math.min(size - 8, Number(endPos - ioReader.getPos())))
    }
    else {
      await ioReader.skip(Math.min(size - 8, Number(endPos - ioReader.getPos())))
    }
  }

  const remainingLength = atom.size - Number(ioReader.getPos() - now)
  if (remainingLength > 0) {
    await ioReader.skip(remainingLength)
  }
  else if (remainingLength < 0) {
    logger.error(`read stsd error, size: ${atom.size}, read: ${atom.size - remainingLength}`)
  }
}
