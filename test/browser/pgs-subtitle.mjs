import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { after, before, test } from 'node:test'
import { chromium } from '../../.browser/node_modules/playwright/index.mjs'
import { display, end, pcs, red, sup, track, white } from '../pgs-fixtures.mjs'

let root, server, origin, browser

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'pgs-subtitle-'))
  await writeFile(join(root, 'inner.sup'), Buffer.concat([
    sup(45000, display(8)),
    sup(270000, display(8, red, 0x80, 1)),
    sup(540000, [pcs({ state: 0, clear: true, number: 2 }), end]),
    sup(720000, display(8, white, 0x80, 3)),
    sup(990000, [pcs({ state: 0, clear: true, number: 4 }), end])
  ]))
  await writeFile(join(root, 'side.sup'), track(80))
  execFileSync('ffmpeg', ['-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=black:s=320x180:r=12:d=12',
    '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=12', '-c:v', 'libx264', '-g', '12', '-profile:v', 'baseline',
    '-c:a', 'aac', 'source.mkv'], { cwd: root })
  execFileSync('mkvmerge', ['-o', 'compressed.mkv', '--cluster-length', '1000ms', '--compression', '0:zlib',
    '--compression', '1:zlib', 'source.mkv', '--compression', '0:zlib', '--cues', '0:all', 'inner.sup'], { cwd: root })
  const info = JSON.parse(execFileSync('mkvmerge', ['-J', 'compressed.mkv'], { cwd: root }))
  assert.deepEqual(info.tracks.map(item => item.properties.codec_id), ['V_MPEG4/ISO/AVC', 'A_AAC', 'S_HDMV/PGS'])
  server = createServer(async (req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    const name = new URL(req.url, 'http://localhost').pathname.slice(1)
    if (!name) {
      res.setHeader('Content-Type', 'text/html')
      res.end('<div id="surface" style="position:relative;width:320px;height:180px"></div><script src="/dist/avplayer/avplayer.js"></script>')
      return
    }
    const base = name.startsWith('dist/') ? process.cwd() : root
    const path = resolve(base, name)
    if (!path.startsWith(base + sep)) return res.writeHead(403).end()
    try {
      const data = await readFile(path)
      res.setHeader('Content-Type', { '.js': 'text/javascript', '.wasm': 'application/wasm' }[extname(name)] || 'application/octet-stream')
      res.setHeader('Accept-Ranges', 'bytes')
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '')
      if (!range) return res.end(data)
      const start = Number(range[1]), end = Math.min(Number(range[2] || data.length - 1), data.length - 1)
      if (start > end) return res.writeHead(416, { 'Content-Range': 'bytes */' + data.length }).end()
      res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + end + '/' + data.length, 'Content-Length': end + 1 - start })
      res.end(data.subarray(start, end + 1))
    }
    catch {
      res.writeHead(404).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'] })
})

after(async () => {
  await browser?.close()
  server?.close()
  if (root) await rm(root, { recursive: true, force: true })
})

async function start(t, delegate) {
  const page = await browser.newPage()
  t.after(() => page.close())
  page.on('pageerror', error => t.diagnostic(error.stack))
  await page.goto(origin)
  const tracks = await page.evaluate(async delegate => {
    const player = window.player = new AVPlayer({
      container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
      checkUseMSE: () => false, enableHardware: false, enableWebCodecs: false, enableWebGPU: false,
      ...(delegate == null ? {} : { delegateBitmapSubtitles: delegate })
    })
    await player.load(location.origin + '/compressed.mkv', {
      isLive: false, externalSubtitles: [{ source: location.origin + '/side.sup', title: 'Side' }]
    })
    const tracks = player.getSubtitleStreams()
    if (delegate !== false) {
      await player.play({ video: true, audio: true, subtitle: true, subtitleStreamId: tracks[0].id, secondarySubtitleStreamId: tracks[1].id })
    }
    return tracks
  }, delegate)
  assert.equal(tracks.length, 2)
  assert.equal(tracks[1].title, 'Side')
  assert.ok(tracks.every(track => track.bitmapSubtitle && track.subtitleSupported === (delegate !== false)))
  return page
}

async function expectPixels(page, expected) {
  await page.waitForFunction(expected => {
    const canvases = [...document.querySelectorAll('#surface .avplayer-bitmap-subtitle-canvas')]
    if (canvases.length !== expected.length) return false
    return expected.every(([x, color], slot) => {
      const pixel = canvases[slot].getContext('2d').getImageData(x, 16, 1, 1).data
      if (color === 'clear') return pixel[3] === 0
      return pixel[3] === 255 && pixel[0] > 250 && (color === 'red' ? pixel[1] < 4 && pixel[2] < 4 : pixel[1] > 250 && pixel[2] > 250)
    })
  }, expected)
}

test('the built-in PGS canvases follow compressed media, external SUP, independent delay, seek, clear and slot release',
  { timeout: 90000 }, async t => {
    const page = await start(t)
    await page.waitForFunction(() => Number(player.currentTime) > 900 && player.getStats().audioFrameDecodeCount > 0
      && player.getStats().videoFrameDecodeCount > 0)
    await page.evaluate(() => player.pause())
    const seek = ms => page.evaluate(async ms => { if (await player.seek(BigInt(ms)) < 0n) throw Error('seek failed') }, ms)
    await seek(1800)
    await expectPixels(page, [[8, 'white'], [80, 'white']])
    assert.equal(await page.evaluate(() => player.readBitmapSubtitles(-1)), null)
    await seek(4400)
    await expectPixels(page, [[8, 'red'], [80, 'red']])
    await page.evaluate(() => player.setSubtitleDelay(2600, 1))
    await expectPixels(page, [[8, 'red'], [80, 'white']])
    await seek(9100)
    await expectPixels(page, [[8, 'white'], [80, 'clear']])
    await page.evaluate(() => player.setSubtitleDelay(0, 1))
    await expectPixels(page, [[8, 'white'], [80, 'white']])
    await page.evaluate(() => player.setSubtitleEnable(false))
    await expectPixels(page, [[80, 'white']])
    await seek(4200)
    await expectPixels(page, [[80, 'red']])
    await page.evaluate(() => player.setSubtitleEnable(false, 1))
    await expectPixels(page, [])
    await page.evaluate(() => player.destroy())
  })

test('explicit delegation delivers byte-identical SUP display sets without allocating a second renderer',
  { timeout: 60000 }, async t => {
    const page = await start(t, true)
    const result = await page.evaluate(async () => {
      const packets = []
      let generation = -1
      for (let i = 0; i < 250; i++) {
        const update = player.readBitmapSubtitles(generation, 1)
        if (update) {
          if (update.invalid || update.format !== 'pgs') throw Error('Invalid PGS update')
          generation = update.generation
          for (const packet of update.packets) packets.push([packet.time, Array.from(packet.data)])
          if (update.ended) break
        }
        await new Promise(resolve => setTimeout(resolve, 16))
      }
      return packets
    })
    assert.deepEqual(result.map(([time]) => time), [500, 3000, 6000, 8000, 11000])
    assert.deepEqual(result[0][1], [...Buffer.concat(display(80))])
    // The public AVPlayer seek accepts milliseconds only. Exercise the
    // running demux thread's byte API directly on the same SUP stream.
    // 5 is inside the first header. 5 * 90 would lie beyond this file.
    const byteReplay = await page.evaluate(async () => {
      await player.pause()
      const { source, render } = player.subtitleSlots[1]
      await render.beforeSeek()
      const BYTE = 2
      const result = await AVPlayer.DemuxerThread.seek(source.taskId, 5n, BYTE, source.stream.index)
      if (result < 0n) throw Error('Byte seek failed')
      render.start()
      let generation = -1
      for (let i = 0; i < 250; i++) {
        const update = player.readBitmapSubtitles(generation, 1)
        if (update) {
          generation = update.generation
          if (update.packets.length) return update.packets[0].time
          if (update.ended) break
        }
        await new Promise(resolve => setTimeout(resolve, 16))
      }
      throw Error('Byte seek missed the next PCS')
    })
    assert.equal(byteReplay, 3000)
    assert.equal(await page.locator('.avplayer-bitmap-subtitle-canvas').count(), 0)
    await page.evaluate(() => player.destroy())
  })

test('explicitly disabling delegated bitmap subtitles does not opt a protected source into native PGS',
  { timeout: 60000 }, async t => {
    const page = await start(t, false)
    assert.equal(await page.locator('.avplayer-bitmap-subtitle-canvas').count(), 0)
    await page.evaluate(() => player.destroy())
  })
