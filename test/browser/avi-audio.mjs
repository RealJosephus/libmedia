import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { chromium } from '../../.browser/node_modules/playwright/index.mjs'

let browser, page, root
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'libmedia-demux-'))
  execFileSync(process.execPath, ['--import', 'tsx', './node_modules/webpack/bin/webpack.js',
    '--config', 'test/browser/avi-audio.config.ts', '--env', 'dist=' + root], {
    env: { ...process.env, NODE_ENV: 'production' }, stdio: 'inherit'
  })
  const bundle = await readFile(join(root, 'avi-audio.js'))
  browser = await chromium.launch()
  page = await browser.newPage()
  page.on('pageerror', error => console.error(error))
  await page.route('http://127.0.0.1/**', route => {
    if (route.request().url().endsWith('/avi-audio.js')) {
      return route.fulfill({ contentType: 'application/javascript', body: bundle })
    }
    return route.fulfill({
      contentType: 'text/html',
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
      body: '<!doctype html><script src="/avi-audio.js"></script>'
    })
  })
  await page.goto('http://127.0.0.1/')
  assert.equal(await page.evaluate(() => typeof window.DemuxCases?.avi), 'function')
})

after(async () => {
  await browser?.close()
  if (root) await rm(root, { force: true, recursive: true })
})

function chunk(id, ...pieces) {
  const body = Buffer.concat(pieces)
  const header = Buffer.alloc(8)
  header.write(id)
  header.writeUInt32LE(body.length, 4)
  return Buffer.concat([header, body, Buffer.alloc(body.length & 1)])
}

function waveFormat(tag, alignment, bits, validBits) {
  const wave = Buffer.alloc(40)
  wave.writeUInt16LE(0xfffe)
  wave.writeUInt16LE(2, 2)
  wave.writeUInt32LE(48000, 4)
  wave.writeUInt32LE(tag === 1 ? 48000 * alignment : 16000, 8)
  wave.writeUInt16LE(alignment, 12)
  wave.writeUInt16LE(bits, 14)
  wave.writeUInt16LE(22, 16)
  wave.writeUInt16LE(validBits, 18)
  wave.writeUInt32LE(3, 20)
  wave.writeUInt32LE(tag, 24)
  wave.write('00001000800000AA00389B71', 28, 'hex')
  return wave
}

function avi(tag, payloads, odml) {
  const main = Buffer.alloc(56)
  main.writeUInt32LE(16, 12)
  main.writeUInt32LE(1, 24)
  const stream = Buffer.alloc(56)
  stream.write('auds')
  stream.writeUInt32LE(1, 20)
  stream.writeUInt32LE(48000, 24)
  stream.writeUInt32LE(payloads.length, 32)
  // The PCM-style block alignment used for DTS by FFmpeg is not a frame duration.
  const wave = waveFormat(tag, tag === 0x2001 ? 4 : 0, 16, 16)

  const idx = Buffer.alloc(odml ? 24 + 8 * payloads.length : 16 * payloads.length)
  const header = () => chunk('LIST', Buffer.from('hdrl'), chunk('avih', main),
    chunk('LIST', Buffer.from('strl'), chunk('strh', stream), chunk('strf', wave),
      ...(odml ? [chunk('indx', idx)] : [])))
  const packets = payloads.map(data => chunk('00wb', data))
  const movi = chunk('LIST', Buffer.from('movi'), ...packets)
  if (odml) {
    idx.writeUInt16LE(2)
    idx[3] = 1
    idx.writeUInt32LE(payloads.length, 4)
    idx.write('00wb', 8)
    idx.writeBigUInt64LE(BigInt(12 + header().length + 8), 12)
  }
  let pos = 4
  for (const [i, packet] of packets.entries()) {
    if (odml) {
      idx.writeUInt32LE(pos + 8, 24 + i * 8)
      idx.writeUInt32LE(payloads[i].length, 28 + i * 8)
    }
    else {
      idx.write('00wb', 16 * i)
      idx.writeUInt32LE(16, 16 * i + 4)
      idx.writeUInt32LE(pos, 16 * i + 8)
      idx.writeUInt32LE(payloads[i].length, 16 * i + 12)
    }
    pos += packet.length
  }
  const file = chunk('RIFF', Buffer.from('AVI '), header(), movi,
    ...(odml ? [] : [chunk('idx1', idx, Buffer.alloc(16))]))
  // The RIFF size and idx1 count still advertise a final entry, but only
  // the first few bytes of that entry actually made it to the file.
  return odml ? file : file.subarray(0, file.length - 11)
}

function encode(codec, format, bitrate, options = []) {
  // Encoder flush and priming can add packets even with -frames:a 1.
  // Supply enough sync words for the MPEG audio probe, then split exactly
  // one verified packet across chunks and append a second copy below.
  const output = execFileSync('ffmpeg', ['-loglevel', 'error', '-nostdin', '-f', 'lavfi',
    '-i', 'anullsrc=r=48000:cl=stereo', '-frames:a', '3', '-c:a', codec, '-b:a', bitrate,
    ...options, '-f', format, 'pipe:1'])
  const demuxer = { mp2: 'mp3', adts: 'aac' }[format] ?? format
  const { packets } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-f', demuxer,
    '-show_entries', 'packet=pos,size', '-of', 'json', 'pipe:0'], { input: output }))
  const size = Number(packets[0].size)
  assert.equal(Number(packets[0].pos), 0)
  assert.ok(Number.isSafeInteger(size) && size > 0 && size === Number(packets[1].pos))
  return output.subarray(0, size)
}

const cases = [
  ['MP3', 0x55, 1152, () => encode('libmp3lame', 'mp3', '128k', ['-write_xing', '0', '-id3v2_version', '0'])],
  ['MP2', 0x50, 1152, () => encode('mp2', 'mp2', '128k')],
  ['ADTS', 0x1600, 1024, () => encode('aac', 'adts', '128k')],
  ['AC-3', 0x2000, 1536, () => encode('ac3', 'ac3', '192k')],
  ['DTS', 0x2001, 512, () => encode('dca', 'dts', '768k', ['-strict', '-2'])],
  ['little-endian DTS', 0x2001, 512, () => encode('dca', 'dts', '768k', ['-strict', '-2']).swap16()],
  ['DTS without four-byte alignment', 0x2001, 512, () => {
    // Model a non-word-aligned demux boundary by shortening the frame
    // and updating its FSIZE field. This variant checks framing only.
    const frame = encode('dca', 'dts', '768k', ['-strict', '-2']).subarray(0, -2)
    assert.equal(frame.length % 4, 2)
    const size = frame.length - 1
    frame[5] = (frame[5] & 0xfc) | (size >> 12)
    frame[6] = size >> 4
    frame[7] = (frame[7] & 15) | (size << 4)
    return frame
  }]
]

for (const [name, tag, duration, generate] of cases) {
  test(name + ' survives split AVI chunks, WAVE_FORMAT_EXTENSIBLE and deferred seeking at EOF', async () => {
    const frame = generate()
    const raw = tag === 0x1600 ? frame.subarray(frame[1] & 1 ? 7 : 9) : frame
    assert.ok(frame.length > 10 && raw.length > 0)
    for (const odml of [false, true]) {
      const tail = Math.min(12, frame.length - 1)
      const file = avi(tag, [
        frame.subarray(0, 2), frame.subarray(2, 9), frame.subarray(9, tail), Buffer.concat([frame.subarray(tail), frame])
      ], odml)
      const result = await page.evaluate(bytes => window.DemuxCases.avi(bytes), Array.from(file))
      assert.equal(result.tag, tag)
      assert.deepEqual(result.index, [0, 1, 2, 3])
      assert.equal(result.before.length, 2)
      for (const [i, packet] of result.before.entries()) {
        assert.equal(packet.stream, 0)
        assert.equal(packet.dts, i === 0 ? 0 : 3)
        assert.equal(packet.pts, packet.dts)
        assert.equal(packet.duration, duration)
        assert.deepEqual(Buffer.from(packet.data), raw)
      }
      assert.deepEqual(result.after, result.before)
    }
  })
}

test('WAV preserves the PCM storage width, valid bits and first data bytes after the GUID', async () => {
  const samples = Buffer.from('00112233004455660077889900aabbcc', 'hex')
  const run = format => page.evaluate(file => window.DemuxCases.wav(file),
    Array.from(chunk('RIFF', Buffer.from('WAVE'), chunk('fmt ', format), chunk('data', samples))))
  const header = waveFormat(1, 8, 32, 24)
  const result = await run(header)
  assert.equal(result.status, 0)
  assert.equal(result.channels, 2)
  assert.equal(result.codedBits, 32)
  assert.equal(result.validBits, 24)
  assert.equal(result.duration, 2)
  assert.equal(result.packet.duration, 2)
  assert.deepEqual(Buffer.from(result.packet.data), samples)
  header.writeUInt16LE(21, 16)
  assert.ok((await run(header)).status < 0)
})

test('AVI seeks both XSUB tracks at the requested time and A/V at the preceding keyframe', async () => {
  const main = Buffer.alloc(56)
  main.writeUInt32LE(16, 12)
  main.writeUInt32LE(4, 24)
  const stream = tag => {
    const sound = tag === 'auds'
    const header = Buffer.alloc(56)
    header.write(sound ? 'auds' : 'vids')
    header.writeUInt32LE(1, 20)
    header.writeUInt32LE(25, 24)
    header.writeUInt32LE(tag.startsWith('DX') ? 2 : 5, 32)
    header.writeUInt32LE(sound ? 4 : 0, 44)
    const format = sound ? waveFormat(1, 4, 16, 16) : Buffer.alloc(40)
    if (!sound) {
      format.writeUInt32LE(40)
      format.writeUInt32LE(320, 4)
      format.writeUInt32LE(180, 8)
      format.writeUInt16LE(24, 14)
      format.write(tag, 16)
    }
    return chunk('LIST', Buffer.from('strl'), chunk('strh', header), chunk('strf', format))
  }
  const header = chunk('LIST', Buffer.from('hdrl'), chunk('avih', main),
    ...['MJPG', 'auds', 'DXSA', 'DXSB'].map(stream))
  const chunks = [], index = []
  let pos = 4
  const push = (tag, data, key = true) => {
    const packet = chunk(tag, data)
    const entry = Buffer.alloc(16)
    entry.write(tag)
    entry.writeUInt32LE(key ? 16 : 0, 4)
    entry.writeUInt32LE(pos, 8)
    entry.writeUInt32LE(data.length, 12)
    chunks.push(packet)
    index.push(entry)
    pos += packet.length
  }
  const xsub = times => Buffer.concat([Buffer.from(times), Buffer.alloc(29)])
  for (let i = 0; i < 5; i++) {
    push('01wb', Buffer.alloc(4, i))
    push('00dc', Buffer.alloc(4, i + 10), i % 2 === 0)
    if (i === 0) {
      push('02dc', xsub('[00:00:00.001-00:00:00.100]'))
      push('03dc', xsub('[00:00:00.001-00:00:00.070]'))
    }
    if (i === 1) {
      push('02dc', xsub('[00:00:00.100-00:00:00.200]'))
      push('03dc', xsub('[00:00:00.070-00:00:00.170]'))
    }
  }
  const file = chunk('RIFF', Buffer.from('AVI '), header,
    chunk('LIST', Buffer.from('movi'), ...chunks), chunk('idx1', ...index))
  const packets = await page.evaluate(bytes => window.DemuxCases.seek(bytes), Array.from(file))
  assert.deepEqual(packets.map(p => [p.stream, p.dts]), [[2, 100], [3, 70], [1, 2], [0, 2]])
  assert.deepEqual(packets.slice(0, 2).map(p => p.duration), [100, 100])
  assert.deepEqual(packets[2].data, [2, 2, 2, 2])
  assert.deepEqual(packets[3].data, [12, 12, 12, 12])
})

test('MPEG-TS accepts a complete short tail only on normal EOF', async () => {
  for (const size of [188, 192, 204]) {
    const packet = Buffer.alloc(size, 0xff)
    packet.set([0x47, 0x40, 0, 0x10], size === 192 ? 4 : 0)
    const prefix = Buffer.from([1, 2, 3])
    const sync = (body, interrupted = false) => page.evaluate(
      ([bytes, size, interrupted]) => window.DemuxCases.sync(bytes, size, interrupted),
      [Array.from(Buffer.concat([prefix, body])), size, interrupted])
    for (const count of [1, 3, 6]) {
      assert.equal(await sync(Buffer.concat(Array(count).fill(packet))), prefix.length)
    }
    assert.notEqual(await sync(packet.subarray(0, -1)), prefix.length)
    assert.notEqual(await sync(packet, true), prefix.length)
  }
})
