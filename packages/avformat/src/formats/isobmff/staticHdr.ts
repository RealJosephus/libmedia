type Point = [number, number]
export interface MasteringDisplay {
  primaries: [Point, Point, Point]
  whitePoint: Point
  maxLuminance: number
  minLuminance: number
}

// ST 2086 uses G, B, R order on the wire and RGB order in codec parameters.
const chromaScale = 50000
const luminanceScale = 10000

export function readMasteringDisplay(payload: Uint8Array): MasteringDisplay {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const point = (at: number): Point => [view.getUint16(at) / chromaScale, view.getUint16(at + 2) / chromaScale]
  return {
    primaries: [point(8), point(0), point(4)], whitePoint: point(12),
    maxLuminance: view.getUint32(16) / luminanceScale, minLuminance: view.getUint32(20) / luminanceScale
  }
}

export function writeMasteringDisplay(display: MasteringDisplay) {
  const bytes = new Uint8Array(24)
  const view = new DataView(bytes.buffer)
  const [red, green, blue] = display.primaries
  const wireOrder = [green, blue, red, display.whitePoint]
  wireOrder.forEach(([x, y], i) => {
    view.setUint16(i * 4, Math.round(x * chromaScale))
    view.setUint16(i * 4 + 2, Math.round(y * chromaScale))
  })
  view.setUint32(16, Math.round(display.maxLuminance * luminanceScale))
  view.setUint32(20, Math.round(display.minLuminance * luminanceScale))
  return bytes
}
