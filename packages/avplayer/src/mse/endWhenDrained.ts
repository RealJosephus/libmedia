interface SourceTrack {
  track: { hasEnded(): boolean }
}

export default function endWhenDrained(source: MediaSource, audio?: SourceTrack, video?: SourceTrack) {
  if (source.readyState !== 'open' || (!audio && !video) || (audio && !audio.track.hasEnded())
    || (video && !video.track.hasEnded())) {
    return false
  }
  source.endOfStream()
  return true
}
