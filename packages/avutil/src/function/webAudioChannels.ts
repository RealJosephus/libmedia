/** Speaker order in Web Audio is left, right, center, LFE, then surround for 5.1. */
export function webAudioSpeakerMask(channels: number): bigint {
  switch (channels) {
    case 1: return 0x4n
    case 2: return 0x3n
    case 4: return 0x603n
    case 6: return 0x60fn
    default: return 0n
  }
}

export function configureAudioDestination(destination: Pick<AudioDestinationNode, 'channelCount' | 'maxChannelCount'>, tracks: number[]) {
  const maximum = destination.maxChannelCount || destination.channelCount || 2
  const channels = Math.min(maximum, Math.max(0, ...tracks) || 2)
  if (destination.channelCount < channels) {
    try {
      destination.channelCount = channels
    }
    catch { /* A fixed destination can report a larger physical maximum. */ }
  }
  return Math.min(channels, destination.channelCount || maximum)
}
