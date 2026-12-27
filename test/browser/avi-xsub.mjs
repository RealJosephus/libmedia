// Interleave two standards-compliant XSUB streams into the same H.264 AVI
// produced by FFmpeg. Its encoder emits DXSB only, so write DXSA here too.
export default function withXsub(video) {
  function chunk(name, body) {
    const header = Buffer.alloc(8)
    header.write(name)
    header.writeUInt32LE(body.length, 4)
    return Buffer.concat([header, body, Buffer.alloc(body.length % 2)])
  }
  const list = (name, ...parts) => chunk('LIST', Buffer.concat([Buffer.from(name), ...parts]))
  const stream = (tag, lang) => {
    const descriptor = Buffer.alloc(56)
    descriptor.write('vids' + tag)
    descriptor.writeUInt32LE(2, 32)
    descriptor.writeUInt16LE(320, 52)
    descriptor.writeUInt16LE(180, 54)
    const bitmap = Buffer.alloc(40)
    bitmap.writeUInt32LE(40)
    bitmap.writeInt32LE(320, 4)
    bitmap.writeInt32LE(180, 8)
    bitmap.writeUInt16LE(1, 12)
    bitmap.writeUInt16LE(24, 14)
    bitmap.write(tag, 16)
    return list('strl', chunk('strh', descriptor), chunk('strf', bitmap),
      chunk('strn', Buffer.from('Subtitle - ' + lang + '-xx;02\0')))
  }
  const display = (alpha, second) => {
    const time = second ? '[00:00:09.125-00:00:16.900]' : '[00:00:00.250-00:00:08.800]'
    const box = Buffer.alloc(14)
    const y = alpha ? 124 : 140
    ;[16, 8, 152, y, 167, y + 7, 18].forEach((value, i) => box.writeUInt16LE(value, 2 * i))
    const palette = Buffer.from([0, 0, 0, 254, 250, 246, 30, 200, 80, 80, 130, 170, ...(alpha ? [0, 109, 245, 255] : [])])
    const rows = Buffer.from(Array.from({ length: 8 }, () => [4, second ? 32 : 16]).flat())
    return Buffer.concat([Buffer.from(time), box, palette, rows])
  }
  const at = video.indexOf('hdrl')
  const header = video.subarray(at + 4, at + video.readUInt32LE(at - 4))
  header.writeUInt32LE(3, header.indexOf('avih') + 8 + 24)
  const hdrl = list('hdrl', header, stream('DXSB', 'en'), stream('DXSA', 'fr'))
  const start = video.indexOf('movi'), idx = video.lastIndexOf('idx1')
  const chunks = [], index = []
  let offset = 4
  function append(tag, flags, body) {
    const payload = chunk(tag, body)
    const entry = Buffer.alloc(16)
    entry.write(tag)
    entry.writeUInt32LE(flags, 4)
    entry.writeUInt32LE(offset, 8)
    entry.writeUInt32LE(body.length, 12)
    index.push(entry)
    chunks.push(payload)
    offset += payload.length
  }
  for (let i = 0; i < video.readUInt32LE(idx + 4) / 16; i++) {
    const entry = idx + 8 + i * 16
    const pos = start + video.readUInt32LE(entry + 8)
    const len = video.readUInt32LE(entry + 12)
    append(video.toString('ascii', pos, pos + 4), video.readUInt32LE(entry + 4), video.subarray(pos + 8, pos + 8 + len))
    if (i === 0 || i === 108) {
      append('01dc', 16, display(false, !!i))
      append('02dc', 16, display(true, !!i))
    }
  }
  return chunk('RIFF', Buffer.concat([Buffer.from('AVI '), hdrl, list('movi', ...chunks), chunk('idx1', Buffer.concat(index))]))
}
