// SPDX-License-Identifier: LGPL-3.0-or-later

import { AVCodecID, AVPacketSideDataType, getSideData, getVideoCodec, getVideoMimeType, requiresWasmVideoDecoder,
  getDolbyVisionMimeType, isDolbyVision, type AVCodecParameters, type AVDOVIDecoderConfigurationRecord } from '@libmedia/avutil'
import { digital2Tag } from '@libmedia/avformat/internal'
import getMediaSource from './getMediaSource'
import { selectHevcSampleEntry } from './selectHevcSampleEntry'

export default function getMseVideoType(parameters: pointer<AVCodecParameters>) {
  if (requiresWasmVideoDecoder(parameters)) {
    return
  }
  const source = getMediaSource()
  if (parameters.codecId !== AVCodecID.AV_CODEC_ID_HEVC) {
    if (isDolbyVision(parameters)) {
      const mime = getDolbyVisionMimeType(parameters)
      if (source.isTypeSupported(mime)) {
        return { mime, entry: '' }
      }
    }
    const mime = getVideoMimeType(parameters)
    return source.isTypeSupported(mime) ? { mime, entry: '' } : undefined
  }
  const side = getSideData(
    addressof(parameters.codedSideData), addressof(parameters.nbCodedSideData),
    AVPacketSideDataType.AV_PKT_DATA_DOVI_CONF
  )
  const record = side ? reinterpret_cast<pointer<AVDOVIDecoderConfigurationRecord>>(side.data) : nullptr
  const dolby = record ? { profile: record.dvProfile, level: record.dvLevel,
    compatibleBase: !!record.blPresentFlag && record.dvBlSignalCompatibilityId > 0 && record.dvProfile !== 5 } : undefined
  return selectHevcSampleEntry(
    getVideoCodec(parameters), digital2Tag(parameters.codecTag),
    dolby, (mime) => source.isTypeSupported(mime)
  )
}
