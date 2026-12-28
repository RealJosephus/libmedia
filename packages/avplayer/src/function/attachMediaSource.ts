function watchManagedStart(element: HTMLMediaElement, isLocal: () => boolean) {
  let timer: ReturnType<typeof setTimeout>
  let finished = false
  function cancel() {
    clearTimeout(timer)
  }
  function playing() {
    cancel()
    const start = element.currentTime
    if (finished || !element.muted || start >= 0.05 || !isLocal()) {
      return
    }
    timer = setTimeout(() => {
      if (element.paused || element.seeking || element.ended || element.ownerDocument.visibilityState !== 'visible' || !isLocal()) {
        return
      }
      const position = element.currentTime
      if (Math.abs(position - start) > 0.005) {
        finished = true; return
      }
      if (element.readyState < 3 || element.playbackRate <= 0) {
        return
      }
      for (let i = 0; i < element.buffered.length; i++) {
        if (element.buffered.start(i) <= position && element.buffered.end(i) >= position + 0.25) {
          // WebKit can display the first picture and leave the clock parked on an already-buffered source.
          finished = true
          element.currentTime = position + 0.001
          return
        }
      }
    }, 1500)
  }
  element.addEventListener('playing', playing)
  element.addEventListener('pause', cancel)
  element.addEventListener('seeking', cancel)
  return () => {
    cancel()
    element.removeEventListener('playing', playing)
    element.removeEventListener('pause', cancel)
    element.removeEventListener('seeking', cancel)
  }
}

/** Keep the local MSE and receiver-playable HLS URLs on the same media element. */
export default function attachMediaSource(
  element: HTMLMediaElement, source: MediaSource | MediaSourceHandle,
  managed: boolean, hlsUrl?: string
): () => void {
  const children: HTMLSourceElement[] = []
  const previousRemotePlayback = element.disableRemotePlayback
  let objectUrl: string
  function candidate(url: string, type: string) {
    const node = element.ownerDocument.createElement('source')
    node.type = type
    node.src = url
    element.appendChild(node)
    children.push(node)
  }
  if (managed) {
    element.disableRemotePlayback = !hlsUrl
  }
  if (typeof MediaSourceHandle === 'function' && source instanceof MediaSourceHandle) {
    const target: { srcObject: MediaProvider | MediaSourceHandle | null } = element
    target.srcObject = source
  }
  else {
    objectUrl = URL.createObjectURL(source as MediaSource)
    if (hlsUrl) {
      candidate(objectUrl, element.nodeName === 'AUDIO' ? 'audio/mp4' : 'video/mp4')
    }
    else {
      element.src = objectUrl
    }
  }
  if (hlsUrl) {
    candidate(hlsUrl, 'application/x-mpegURL')
  }
  const stopWatching = managed && element.nodeName === 'VIDEO' ? watchManagedStart(
    element,
    () => objectUrl ? element.currentSrc === objectUrl : element.srcObject === source
  ) : undefined
  let attached = true
  return () => {
    if (!attached) {
      return
    }
    attached = false
    stopWatching?.()
    for (const child of children) {
      child.remove()
    }
    if (element.srcObject === source) {
      element.srcObject = null
    }
    if (objectUrl && element.getAttribute('src') === objectUrl) {
      element.removeAttribute('src')
    }
    element.load()
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl)
    }
    if (managed) {
      element.disableRemotePlayback = previousRemotePlayback
    }
  }
}
