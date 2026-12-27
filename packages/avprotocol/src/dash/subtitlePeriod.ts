import type { Media } from './type'

/** SegmentTimeline uses media ticks while fixed-duration template URLs use
 * an ordinal. Both still carry samples on the media presentation clock. */
export function bindSubtitlePeriod(media: Media, start: number, duration: number, presentationOffset: number, timeline: boolean) {
  if (media.file && (media.mimeType === 'text/vtt' || media.mimeType === 'application/ttml+xml')) {
    media.mediaSegments = [{ idx: 0, url: media.file, start: 0, end: duration, segmentDuration: duration, pending: false }]
    media.file = undefined
  }
  const sampleOffset = start - presentationOffset
  const segmentOffset = timeline ? sampleOffset : start
  for (const segment of media.mediaSegments ?? []) {
    segment.start += segmentOffset
    segment.end += segmentOffset
    segment.initialization = media.initSegment
    segment.clock = {
      id: start + '/' + segment.idx,
      startMs: Math.round(segment.start * 1000),
      endMs: Math.round(segment.end * 1000),
      offsetMs: Math.round(sampleOffset * 1000),
      mimeType: media.mimeType
    }
  }
}

export function sameSubtitle(a: Media, b: Media) {
  return a.lang === b.lang && a.mimeType === b.mimeType && a.codecs === b.codecs
    && (a.id != null ? a.id === b.id : !!a.initSegment && a.initSegment === b.initSegment)
}
