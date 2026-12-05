/** Number of 128-sample render quanta to request in each of the two PCM buffers. */
export default function pcmBufferLength(requested: number | undefined, timed: boolean, desktop: boolean): number {
  if (typeof requested === 'number' && Number.isSafeInteger(requested) && requested > 0) {
    return requested
  }
  // An independently decoded soundtrack must keep playing through a late worker response.
  return timed ? 48 : desktop ? 10 : 20
}
