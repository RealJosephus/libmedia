/** Missing optional modules belong to this stream analysis. Playback or a new file can try again. */
export default function probeDecoderResource<Media, Codec, Resource>(load: (media: Media, codec: Codec) => Resource | Promise<Resource>) {
  const missing = new Set<Codec>()
  return async (media: Media, codec: Codec) => {
    if (missing.has(codec)) {
      return
    }
    const resource = await load(media, codec)
    if (resource == null) {
      missing.add(codec)
    }
    return resource
  }
}
