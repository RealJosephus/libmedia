const gibibytePages = 16384

export function hasMobileWebKitFeatures(features?: object, scope?: object) {
  // WebKit exposes navigator.standalone on macOS too. The legacy Window orientation IDL is mobile-only.
  return !!(features && 'standalone' in features && scope && 'orientation' in scope)
}

export function browserHeapLimits(features?: object, scope?: object): number[] {
  const memory = features && 'deviceMemory' in features ? Number(features.deviceMemory) : 0
  // A second decoder or subtitle worker may leave less address space for
  // this heap. Try a 256 MiB ceiling only if larger reservations fail.
  const small = [gibibytePages / 2, gibibytePages / 4]
  if (memory > 0 && memory <= 2) {
    return small
  }
  if ((memory > 0 && memory <= 4) || hasMobileWebKitFeatures(features, scope)) {
    return [gibibytePages, ...small]
  }
  return [2 * gibibytePages, gibibytePages, ...small]
}

export function reserveHeap<T>(initial: number, limits: readonly number[], allocate: (maximum: number) => T) {
  let failure: Error = new RangeError('Initial WebAssembly heap exceeds its maximum')
  for (const maximum of limits) {
    if (maximum < initial) {
      continue
    }
    try {
      return { memory: allocate(maximum), maximum }
    }
    catch (error) {
      if (!(error instanceof RangeError) && !(error instanceof Error && /out of memory/i.test(error.message))) {
        throw error
      }
      failure = error
    }
  }
  throw failure
}

export function decoderThreadCount(requested: number, cores: number, maximumPages: number) {
  const budget = maximumPages <= gibibytePages / 2 ? 2 : maximumPages <= gibibytePages ? 4 : requested
  return Math.max(1, Math.min(requested, cores || 1, budget))
}
