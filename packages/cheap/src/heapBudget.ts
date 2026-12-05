const gibibytePages = 16384

export function browserHeapLimits(features?: object): number[] {
  const memory = features && 'deviceMemory' in features ? Number(features.deviceMemory) : 0
  if (memory > 0 && memory <= 2) return [gibibytePages / 2]
  if ((memory > 0 && memory <= 4) || (features && 'standalone' in features)) {
    return [gibibytePages, gibibytePages / 2]
  }
  return [2 * gibibytePages, gibibytePages, gibibytePages / 2]
}

export function reserveHeap<T>(initial: number, limits: readonly number[], allocate: (maximum: number) => T) {
  let failure: RangeError = new RangeError('Initial WebAssembly heap exceeds its maximum')
  for (const maximum of limits) {
    if (maximum < initial) continue
    try { return { memory: allocate(maximum), maximum } }
    catch (error) {
      if (!(error instanceof RangeError)) throw error
      failure = error
    }
  }
  throw failure
}

export function decoderThreadCount(requested: number, cores: number, maximumPages: number) {
  const budget = maximumPages <= gibibytePages / 2 ? 2 : maximumPages <= gibibytePages ? 4 : requested
  return Math.max(1, Math.min(requested, cores || 1, budget))
}
