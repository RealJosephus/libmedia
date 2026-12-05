/** Keep the local MSE and receiver-playable HLS URLs on the same media element. */
export default function attachMediaSource(element: HTMLMediaElement, source: MediaSource | MediaSourceHandle,
  managed: boolean, hlsUrl?: string): () => void {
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
  if (managed) element.disableRemotePlayback = !hlsUrl
  if (typeof MediaSourceHandle === 'function' && source instanceof MediaSourceHandle) {
    const target: { srcObject: MediaProvider | MediaSourceHandle | null } = element
    target.srcObject = source
  }
  else {
    objectUrl = URL.createObjectURL(source as MediaSource)
    if (hlsUrl) candidate(objectUrl, element.nodeName === 'AUDIO' ? 'audio/mp4' : 'video/mp4')
    else element.src = objectUrl
  }
  if (hlsUrl) candidate(hlsUrl, 'application/x-mpegURL')
  let attached = true
  return () => {
    if (!attached) return
    attached = false
    for (const child of children) child.remove()
    if (element.srcObject === source) element.srcObject = null
    if (objectUrl && element.getAttribute('src') === objectUrl) element.removeAttribute('src')
    element.load()
    if (objectUrl) URL.revokeObjectURL(objectUrl)
    if (managed) element.disableRemotePlayback = previousRemotePlayback
  }
}
