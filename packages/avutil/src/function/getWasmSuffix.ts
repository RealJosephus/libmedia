// The SIMD and memory64 packs also contain atomic instructions.
export default function getWasmSuffix(memory64: boolean, atomic: boolean, simd: boolean): string | null {
  if (memory64) {
    return atomic && simd ? '-64' : null
  }
  if (!atomic) {
    return ''
  }
  return simd ? '-simd' : '-atomic'
}
