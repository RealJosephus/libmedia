import { addAVPacketData, addAVPacketSideData, type AVPacket, AVPacketSideDataType, avMalloc } from '@libmedia/avutil'
import { memcpyFromUint8Array } from '@libmedia/cheap'
import type { WebVttPayload } from './cues'

export default function writePayload(packet: pointer<AVPacket>, payload: WebVttPayload) {
  function copy(bytes: Uint8Array) {
    const data: pointer<uint8> = avMalloc(bytes.length)
    memcpyFromUint8Array(data, bytes.length, bytes)
    return data
  }
  const bytes = payload.text.length ? payload.text : Uint8Array.of(0)
  addAVPacketData(packet, copy(bytes), bytes.length)
  if (payload.identifier?.length) {
    addAVPacketSideData(packet, AVPacketSideDataType.AV_PKT_DATA_WEBVTT_IDENTIFIER, copy(payload.identifier), payload.identifier.length)
  }
  if (payload.settings?.length) {
    addAVPacketSideData(packet, AVPacketSideDataType.AV_PKT_DATA_WEBVTT_SETTINGS, copy(payload.settings), payload.settings.length)
  }
}
