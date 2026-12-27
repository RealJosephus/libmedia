export function segment(type, data = []) {
  return Buffer.from([type, data.length >>> 8, data.length & 255, ...data])
}

export function pcs({ x = 8, y = 16, state = 0x80, width = 320, height = 180, update = false, clear = false,
  crop, number = 0, forced = false } = {}) {
  const pos = [0, 1, 0, (crop ? 0x80 : 0) | (forced ? 0x40 : 0), x >> 8, x & 255, y >> 8, y & 255]
  return segment(0x16, [width >> 8, width & 255, height >> 8, height & 255, 0x10,
    number >> 8, number & 255, state, update ? 0x80 : 0, 0, ...(clear || update ? [0] : [1, ...pos, ...(crop || [])])])
}

export const white = [235, 128, 128, 255]
export const red = [81, 240, 90, 255]
export const palette = (rgba = white, version = 0) => segment(0x14, [0, version, 1, ...rgba, 0, 16, 128, 128, 0])
export const end = segment(0x80)
export const raster = [1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0]

export function object(data = raster, flags = 0xc0, total = data.length) {
  return segment(0x15, [0, 1, 0, flags, ...(flags & 0x80 ? [0, 0, total + 4, 0, 4, 0, 2] : []), ...data])
}

export function windowAt(x, y = 16) {
  return segment(0x17, [1, 0, x >> 8, x & 255, y >> 8, y & 255, 0, 4, 0, 2])
}

export function display(x = 8, color = white, state = 0x80, number = 0) {
  return [pcs({ x, state, number }), windowAt(x), palette(color), object(), end]
}

export function sup(pts, segments, dts = 0) {
  const header = Buffer.alloc(10)
  header.write('PG')
  header.writeUInt32BE(pts >>> 0, 2)
  header.writeUInt32BE(dts >>> 0, 6)
  return Buffer.concat(segments.flatMap(part => [header, part]))
}

export function track(x) {
  return Buffer.concat([
    sup(45000, display(x)),
    sup(270000, [pcs({ state: 0, update: true, number: 1 }), palette(red, 1), end]),
    sup(540000, [pcs({ state: 0, clear: true, number: 2 }), end]),
    sup(720000, display(x, white, 0x40, 3)),
    sup(990000, [pcs({ state: 0, clear: true, number: 4 }), end])
  ])
}
