/** Start the muxer once the source is open and the user agent requests media. */
export function observeStreaming(
  source: MediaSource, openBuffers: () => void, start: () => void,
  demandChanged: (enabled: boolean) => void
) {
  const managed = 'streaming' in source && 'onstartstreaming' in source
  let demand = !managed || !!source.streaming, opened = false, started = false
  function startIfReady() {
    if (opened && demand && !started) {
      started = true
      start()
    }
  }
  function onOpen() {
    if (!opened) {
      opened = true
      openBuffers()
    }
    startIfReady()
  }
  function setDemand(enabled: boolean) {
    demand = enabled
    demandChanged(enabled)
    startIfReady()
  }
  const onStart = () => setDemand(true), onEnd = () => setDemand(false)
  source.addEventListener('sourceopen', onOpen)
  if (managed) {
    source.addEventListener('startstreaming', onStart)
    source.addEventListener('endstreaming', onEnd)
    demandChanged(demand)
  }
  return () => {
    source.removeEventListener('sourceopen', onOpen)
    source.removeEventListener('startstreaming', onStart)
    source.removeEventListener('endstreaming', onEnd)
  }
}
