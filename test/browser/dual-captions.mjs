import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as timeout } from 'node:timers/promises'
import { chromium } from '../../.browser/node_modules/playwright/index.mjs'
import withXsub from './avi-xsub.mjs'
import { pair, programme, show } from '../closed-caption-fixtures.mjs'
import { multiplex, statement, teletextData } from '../arib-fixtures.mjs'

let root, server, origin, browser
const reads = []
const stalled = new Map()

async function prepare() {
  const write = (name, data) => writeFile(join(root, name), data)
  const ffmpeg = args => execFileSync('ffmpeg', ['-loglevel', 'error', '-nostdin', ...args], { cwd: root })
  const stamp = time => '00:00:' + String(time).padStart(2, '0') + '.000'
  for (const language of ['en', 'fr']) {
    const playlist = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:3', '#EXT-X-MEDIA-SEQUENCE:0']
    const cues = []
    for (let i = 0; i < 6; i++) {
      const file = language + '-' + (i + 1) + '.vtt'
      playlist.push('#EXTINF:3,', file)
      const cue = stamp(3 * i) + ' --> ' + stamp(3 * (i + 1)) + '\n' + language + ' ' + i
      const mapped = i % 2
        ? 'WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000, MPEGTS:' + i * 270000 + '\n\n'
          + stamp(0) + ' --> ' + stamp(3) + '\n' + language + ' ' + i
        : 'WEBVTT\n\n' + cue
      await write(file, mapped + '\n\n')
      cues.push((i + 1) + '\n' + cue.replaceAll('.', ','))
    }
    await write(language + '.srt', cues.join('\n\n') + '\n\n')
    await write(language + '.m3u8', [...playlist, '#EXT-X-ENDLIST', ''].join('\n'))
  }
  await write('side.vtt', [
    'WEBVTT', 'X-TIMESTAMP-MAP=LOCAL:00:00:05.000,MPEGTS:0', '',
    'East', '00:00:05.000 --> 00:00:13.275 vertical:rl line:35%,center position:60%,line-right size:55% align:end',
    '<b>Side caption</b>', '', 'West', '00:00:13.625 --> 00:00:22.900 line:-1', 'Next caption', ''
  ].join('\n'))
  await write('styled.ass', [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 320', 'PlayResY: 180', '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,14,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,0,0,10,1',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:00.00,0:00:17.90,Default,,0,0,0,,Styled line', ''
  ].join('\n'))
  ffmpeg(['-f', 'lavfi', '-i', 'color=black:s=320x180:r=12:d=18', '-i', 'en.srt', '-i', 'fr.srt', '-i', 'styled.ass',
    '-map', '0:v', '-map', '1:s', '-map', '2:s', '-map', '3:s', '-c:v', 'libx264', '-g', '12', '-profile:v', 'baseline',
    '-c:s', 'copy', '-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=fra',
    '-disposition:s:0', 'default', '-cluster_time_limit', '1000', 'movie.mkv'])
  ffmpeg(['-i', 'movie.mkv', '-map', '0:v', '-c', 'copy', '-muxdelay', '0', '-f', 'mpegts', 'video.ts'])
  ffmpeg(['-i', 'movie.mkv', '-map', '0:v', '-c', 'copy', '-t', '6', '-cluster_time_limit', '950', '-write_crc32', '0', 'preview.mkv'])
  ffmpeg(['-i', 'movie.mkv', '-map', '0:v', '-map', '0:s:0', '-map', '0:s:1', '-c:v', 'copy',
    '-c:s', 'mov_text', '-movflags', 'faststart', 'timed.mp4'])
  await write('captions.h264', programme())
  const cc = ['-r', '12', '-f', 'h264', '-i', 'captions.h264', '-c:v', 'copy']
  ffmpeg([...cc, '-muxdelay', '0', '-f', 'mpegts', 'captions.ts'])
  ffmpeg([...cc, '-movflags', 'faststart', 'captions.mp4'])
  await write('arib.ts', multiplex(await readFile(join(root, 'video.ts'))))
  await write('teletext.ts', multiplex(await readFile(join(root, 'video.ts')), true))
  ffmpeg(['-i', 'movie.mkv', '-itsoffset', '12', '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=5',
    '-map', '0:v', '-map', '1:a', '-map', '0:s:0', '-map', '0:s:1', '-c', 'copy', '-c:a', 'aac', 'late.mkv'])
  execFileSync('mkvmerge', ['-o', 'compressed.mkv', '--compression', '1:zlib', '--compression', '2:zlib',
    '--cluster-length', '1000ms', 'movie.mkv'], { cwd: root })
  ffmpeg(['-i', 'movie.mkv', '-map', '0:v', '-c', 'copy', '-bsf:v', 'h264_mp4toannexb', '-vtag', 'H264', 'video.avi'])
  await write('subtitles.avi', withXsub(await readFile(join(root, 'video.avi'))))
  ffmpeg(['-xerror', '-i', 'subtitles.avi', '-map', '0:s', '-c:s', 'dvdsub', '-f', 'matroska', 'decoded.mks'])
  ffmpeg(['-i', 'movie.mkv', '-map', '0:v', '-c', 'copy', '-f', 'hls', '-hls_segment_type', 'fmp4',
    '-hls_playlist_type', 'vod', '-hls_time', '3', 'video.m3u8'])
  await write('movie.m3u8', [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="en.m3u8"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="French",LANGUAGE="fr",DEFAULT=NO,AUTOSELECT=YES,URI="fr.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=200000,RESOLUTION=320x180,CODECS="avc1.42C01E",SUBTITLES="subs"', 'video.m3u8', ''
  ].join('\n'))
  const hls = await readFile(join(root, 'movie.m3u8'), 'utf8')
  await write('partial.m3u8', hls.replace('URI="en.m3u8"', 'URI="missing.m3u8"'))
  await write('abort.m3u8', hls.replace('#EXT-X-STREAM-INF:',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="German",LANGUAGE="de",DEFAULT=NO,URI="stalled.m3u8"\n#EXT-X-STREAM-INF:'))
  await write('restart.m3u8', hls.replace('URI="en.m3u8"', 'URI="restart-en.m3u8"'))
  const reset = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:3', '#EXT-X-MEDIA-SEQUENCE:0']
  for (let i = 0; i < 6; i++) {
    if (i === 2) reset.push('#EXT-X-DISCONTINUITY')
    reset.push('#EXTINF:3,', 'restart-' + i + '.vtt')
    const cue = i < 2
      ? 'WEBVTT\n\n00:00:00.000 --> 00:00:04.800\nen 0\n\n00:00:01.000 --> 00:00:05.000\nOther speaker'
      : 'WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:' + (i - 2) * 270000
        + '\n\n00:00:00.000 --> 00:00:03.000\nen ' + i
    await write('restart-' + i + '.vtt', cue)
    const period = i < 3 ? 0 : 1, base = i % 3 * 3, presentation = base + period * 2
    await write('period-' + period + '-' + (i % 3 + 1) + '.vtt', 'WEBVTT\n\n' + stamp(base) + ' --> ' + stamp(base + 3) + '\nen ' + i)
    await write('period-' + period + '-' + (i % 3 + 1) + '.ttml',
      '<tt xmlns="http://www.w3.org/ns/ttml"><body>\n<div><p begin="' + stamp(presentation) + '" end="' + stamp(presentation + 3)
        + '">fr ' + i + '</p></div>\n</body></tt>')
  }
  await write('restart-en.m3u8', [...reset, '#EXT-X-ENDLIST', ''].join('\n'))
  ffmpeg(['-i', 'movie.mkv', '-map', '0:v', '-c', 'copy', '-f', 'dash', '-seg_duration', '3', 'video.mpd'])
  const manifest = await readFile(join(root, 'video.mpd'), 'utf8')
  const text = ['en', 'fr'].map((lang, i) =>
    '<AdaptationSet contentType="text" mimeType="text/vtt" lang="' + lang + '"><Representation id="' + (i + 5)
    + '" bandwidth="200"><SegmentTemplate startNumber="1" timescale="1" duration="3" media="' + lang
    + '-$Number$.vtt"/></Representation></AdaptationSet>').join('\n')
  await write('movie.mpd', manifest.replace('</Period>', text + '</Period>'))
  await write('abort.mpd', manifest.replace('</Period>', text
    + '<AdaptationSet contentType="text" mimeType="text/vtt" lang="de"><Representation id="7" bandwidth="200">'
    + '<BaseURL>stalled.vtt</BaseURL></Representation></AdaptationSet></Period>'))
  const periods = [0, 1].map(n =>
    '<Period id="' + n + '" start="PT' + n * 9 + 'S" duration="PT9S">'
    + '<AdaptationSet contentType="video" mimeType="video/mp4"><Representation id="0" codecs="avc1.42C01E" width="320" height="180" bandwidth="200000">'
    + '<SegmentTemplate initialization="init-stream0.m4s" media="chunk-stream0-$Number%05d$.m4s" startNumber="' + (n * 3 + 1)
    + '" timescale="1" duration="3"/></Representation></AdaptationSet>'
    + '<AdaptationSet contentType="text" mimeType="text/vtt" lang="en"><Representation id="english" bandwidth="200">'
    + '<SegmentTemplate media="period-' + n + '-$Number$.vtt" timescale="1" duration="3"/></Representation></AdaptationSet>'
    + '<AdaptationSet contentType="text" mimeType="application/ttml+xml" lang="fr"><Representation id="french" bandwidth="200">'
    + '<SegmentTemplate media="period-' + n + '-$Number$.ttml" timescale="1000" duration="3000" presentationTimeOffset="' + (n * 2000)
    + '"/></Representation></AdaptationSet></Period>')
  await write('periods.mpd', '<MPD type="static" mediaPresentationDuration="PT18S" minBufferTime="PT1S">' + periods.join('') + '</MPD>')
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'subtitle-engine-'))
  await prepare()
  server = createServer(async (req, res) => {
    const name = new URL(req.url, 'http://localhost').pathname.slice(1)
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    if (!name) {
      res.setHeader('Content-Type', 'text/html')
      res.end('<div id="surface" style="position:relative;width:320px;height:180px"></div><script src="/dist/avplayer/avplayer.js"></script>')
      return
    }
    const stall = stalled.get(name)
    if (stall) {
      stall.count++
      req.socket.once('close', () => stall.closed.resolve())
      res.writeHead(200, { 'Content-Length': 1024, 'Cache-Control': 'no-store',
        'Content-Type': name.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'text/vtt' })
      res.write(name.endsWith('.m3u8') ? '#EXTM3U' : 'WEB', () => stall.started.resolve())
      return
    }
    const base = name.startsWith('dist/') ? process.cwd() : root
    const path = resolve(base, name)
    if (!path.startsWith(base + sep)) return res.writeHead(403).end()
    try {
      const data = await readFile(path)
      reads.push(name)
      const type = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.m3u8': 'application/vnd.apple.mpegurl',
        '.mpd': 'application/dash+xml', '.vtt': 'text/vtt' }[extname(name)] || 'application/octet-stream'
      res.setHeader('Content-Type', type)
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

test('cached video packets honor cue positions, late timestamps, empty clusters and visibility', { timeout: 45000 }, async t => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(origin)
  const open = async name => {
    const cues = await page.evaluate(async name => {
      const player = window.player = new AVPlayer({
        container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
        checkUseMSE: () => false, enableHardware: false, enableWebCodecs: false, enableWebGPU: false
      })
      await player.load(location.origin + '/' + name, { isLive: false, formatOptions: { collectCuePreviews: true } })
      const { cues } = player.getStreams().find(stream => stream.matroskaPreview).matroskaPreview
      await player.play({ video: true, audio: false, subtitle: false })
      return cues
    }, name)
    assert.ok(cues.length >= 4)
    await page.waitForFunction(time => Number(player.currentTime) > time * 1000, cues[3].timeSeconds)
    await page.evaluate(() => player.pause())
    return cues
  }
  const cached = cue => page.evaluate(async ({ timeSeconds, clusterOffset, relativePosition }) => {
    const value = await player.bufferedCue(timeSeconds, clusterOffset, 512 * 1024, relativePosition)
    return value?.packet?.length ?? 0
  }, cue)
  const cues = await open('preview.mkv')
  const key = cues[1]
  assert.ok(Number.isSafeInteger(key.relativePosition))
  assert.ok(await cached(key))
  assert.equal(await cached({ ...key, relativePosition: key.relativePosition + 1 }), 0)
  assert.equal(await cached({ ...key, clusterOffset: key.clusterOffset + 1 }), 0)
  await page.evaluate(() => player.destroy())
  // Change only INV in a real FFmpeg SimpleBlock. The decoder still needs
  // that packet to play the video leading up to the following keyframe.
  const bytes = await readFile(join(root, 'preview.mkv'))
  const width = at => Math.clz32(bytes[at]) - 23
  const cluster = key.clusterOffset
  assert.equal(bytes.readUInt32BE(cluster), 0x1f43b675)
  const element = cluster + 4 + width(cluster + 4) + key.relativePosition
  assert.equal(bytes[element], 0xa3)
  const track = element + 1 + width(element + 1)
  const flags = track + width(track) + 2
  assert.equal(bytes[flags] & 0x88, 0x80)
  // Keep the genuine cue table, all keyframes and all later offsets. Move
  // Timestamp behind several Blocks and use its old slot for Position.
  const reordered = Buffer.from(bytes)
  const sizeAt = cluster + 4
  const start = sizeAt + width(sizeAt)
  const length = at => bytes.readUIntBE(at, width(at)) - 2 ** (7 * width(at))
  const end = start + length(sizeAt)
  const segment = bytes.indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67])) + 4
  assert.equal(bytes[start], 0xe7)
  assert.equal(element - start, 4)
  reordered[start] = 0xa7
  reordered.writeUInt16BE(cluster - segment - width(segment), start + 2)
  let after = element
  for (let i = 0; i < 3; i++) {
    assert.equal(bytes[after], 0xa3)
    after += 1 + width(after + 1) + length(after + 1)
  }
  after += bytes.copy(reordered, after, start, element)
  reordered.writeUIntBE(2 ** (7 * width(sizeAt)) + after - start, sizeAt, width(sizeAt))
  // Replace only the remaining dependent frames with a timestamp-only
  // Cluster and padding. No earlier block can be replayed as its contents.
  const empty = Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x84, 0xe7, 0x82, 0x05, 0xdc])
  after += empty.copy(reordered, after)
  const gap = end - after - 3
  assert.ok(gap > 0 && gap < 0x3fff)
  reordered[after] = 0xec
  reordered.writeUInt16BE(0x4000 + gap, after + 1)
  reordered.fill(0, after + 3, end)
  await writeFile(join(root, 'late-timestamp.mkv'), reordered)
  const shifted = await open('late-timestamp.mkv')
  assert.deepEqual(shifted, cues)
  assert.ok(await cached(shifted[1]))
  assert.equal(await cached({ ...shifted[1], timeSeconds: 0 }), 0)
  assert.ok(await cached(shifted[2]))
  await page.evaluate(() => player.destroy())
  bytes[flags] |= 8
  await writeFile(join(root, 'hidden.mkv'), bytes)
  const hidden = await open('hidden.mkv')
  assert.equal(await cached(hidden[1]), 0)
  assert.ok(await cached(hidden[2]))
  await page.evaluate(() => player.destroy())
})

test('pre-play seek delivers each compressed Matroska cue once, including a delayed cue before the video cluster',
  { timeout: 75000 }, async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    page.on('pageerror', error => t.diagnostic(error.stack))
    await page.goto(origin)
    await page.evaluate(async () => {
      const player = window.player = new AVPlayer({
        container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
        checkUseMSE: () => false, enableHardware: false, enableWebCodecs: false, enableWebGPU: false
      })
      await player.load(location.origin + '/compressed.mkv', { isLive: false })
      const [left, right] = player.getSubtitleStreams()
      if (await player.seek(10400n) < 0n) throw Error('pre-play seek failed')
      player.setSubtitleDelay(3200, 1)
      await player.play({ video: true, audio: false, subtitle: true, subtitleStreamId: left.id, secondarySubtitleStreamId: right.id })
      player.delegateText(true)
      player.delegateText(true, 1)
    })
    await page.waitForFunction(() => Number(player.currentTime) >= 10400 && [0, 1].every(i => player.readTextSubtitles(i, 10400).length))
    await page.evaluate(() => player.pause())
    // Wait for demux to pass the first post-seek cue on both lanes.
    await page.waitForFunction(() => [0, 1].every(i => player.readTextSubtitles(i, 13600).length))
    assert.deepEqual(await page.evaluate(() => [0, 1].map(i => player.readTextSubtitles(i, 10400).map(cue => cue.text))),
      [['en 3'], ['fr 2']])
    await page.evaluate(() => player.destroy())
  })

test('Matroska can reopen a delayed subtitle after the demuxer reads to EOF', { timeout: 45000 }, async t => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(origin)
  await page.evaluate(async () => {
    const bytes = new Uint8Array(await (await fetch('/movie.mkv')).arrayBuffer())
    let position = 0
    const input = window.input = new class extends AVPlayer.IOLoader.CustomIOLoader {
      restores = 0
      get ext() { return 'mkv' }
      get flags() { return 1 | 4 }
      get minBuffer() { return 24 }
      async open() { return 0 }
      async size() { return BigInt(bytes.length) }
      async stop() {}
      async seek(offset) {
        position = Number(offset)
        if (position === bytes.length) this.restores++
        return 0
      }
      async read(output) {
        if (position === bytes.length) return -(1 << 20)
        const chunk = bytes.subarray(position, position + output.length)
        output.set(chunk)
        position += chunk.length
        return chunk.length
      }
    }()
    const player = window.player = new AVPlayer({
      container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
      checkUseMSE: () => true, enableHardware: false, enableWebCodecs: false, enableWebGPU: false
    })
    await player.load(input, { isLive: false })
    if (await player.seek(10400n) < 0n) throw Error('pre-play seek failed')
    await player.play({ video: true, audio: false, subtitle: false, preferMSE: true })
  })
  await page.waitForFunction(() => Number(player.currentTime) >= 10400)
  await page.evaluate(async () => {
    await player.pause()
    input.restores = 0
    player.setSubtitleDelay(3200)
    await player.selectSubtitle(player.getSubtitleStreams()[0].id)
    player.delegateText(true)
  })
  await page.waitForFunction(() => player.readTextSubtitles(0, 10400).some(cue => cue.text === 'en 2'))
  assert.ok(await page.evaluate(() => input.restores > 0), 'the cue lookup restored the end of the source')
  await page.evaluate(() => player.destroy())
  assert.equal(await page.evaluate(() => AVPlayer.Instances.length), 0)
})

test('missing default HLS captions leave the video and the selected second rendition usable',
  { timeout: 75000 }, async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    page.on('pageerror', error => t.diagnostic(error.stack))
    await page.goto(origin)
    const tracks = await page.evaluate(async () => {
      const player = window.player = new AVPlayer({
        container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist', checkUseMSE: () => true
      })
      await player.load(location.origin + '/partial.m3u8', { isLive: false, ioLoaderOptions: { retryCount: 0 } })
      const list = player.getSubtitleStreams()
      await player.play({ video: true, audio: false, subtitle: true, preferMSE: true, subtitleStreamId: list[1].id })
      player.delegateText(true)
      return list
    })
    await page.waitForFunction(() => Number(player.currentTime) > 100 && player.readTextSubtitles().some(cue => cue.text === 'fr 0'))
    await page.evaluate(() => player.pause())
    await assert.rejects(page.evaluate(id => player.selectSubtitle(id), tracks[0].id))
    assert.equal(await page.evaluate(() => player.getSelectedSubtitleStreamId()), tracks[1].id)
    assert.deepEqual(await page.evaluate(() => player.readTextSubtitles().map(cue => cue.text)), ['fr 0'])
    await page.evaluate(() => player.destroy())
  })

for (const [file, blocked] of [['abort.m3u8', 'stalled.m3u8'], ['abort.mpd', 'stalled.vtt']]) {
  test(file + ' cancels a partial response at the socket without affecting either committed rendition',
    { timeout: 75000 }, async t => {
      const page = await browser.newPage()
      t.after(() => { stalled.delete(blocked); return page.close() })
      const bounded = (promise, stage) => Promise.race([promise, timeout(7000, undefined, { ref: false }).then(() => {
        throw Error('Timed out waiting for ' + stage)
      })])
      page.on('pageerror', error => t.diagnostic(error.stack))
      await page.goto(origin)
      await page.evaluate(async file => {
        const player = window.player = new AVPlayer({
          container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist', checkUseMSE: () => true
        })
        await player.load(location.origin + '/' + file, { isLive: false, ioLoaderOptions: { retryCount: 0 } })
        const ids = window.ids = player.getSubtitleStreams().map(track => track.id)
        await player.play({ video: true, audio: false, subtitle: true, preferMSE: true, subtitleStreamId: ids[0],
          secondarySubtitleStreamId: ids[1] })
        player.delegateText(true)
        player.delegateText(true, 1)
      }, file)
      await page.waitForFunction(() => Number(player.currentTime) > 100 && player.readTextSubtitles(1).length)
      await page.evaluate(() => player.pause())
      for (const action of ['signal', 'replace', 'disable']) {
        const stall = { started: Promise.withResolvers(), closed: Promise.withResolvers(), count: 0 }
        stalled.set(blocked, stall)
        assert.equal(await page.evaluate(async () => {
          const controller = new AbortController()
          controller.abort()
          return player.selectSubtitle(ids[2], 1, controller.signal).then(() => 'accepted', error => error.name)
        }), 'AbortError')
        await page.evaluate(() => {
          window.owner = new AbortController()
          window.pending = player.selectSubtitle(ids[2], 1, owner.signal).then(() => 'accepted', error => error.name)
        })
        await bounded(stall.started.promise, 'the first response bytes')
        await bounded(page.evaluate(async action => {
          if (action === 'signal') owner.abort()
          else if (action === 'replace') await player.selectSubtitle(ids[1], 1)
          else await player.setSubtitleEnable(false, 1)
        }, action), action)
        await bounded(stall.closed.promise, 'HTTP socket closure')
        assert.equal(await page.evaluate(() => pending), 'AbortError')
        assert.equal(stall.count, 1)
        assert.equal(await page.evaluate(() => player.isSubtitleEnabled(1)), action !== 'disable')
        assert.equal(await page.evaluate(() => player.getSelectedSubtitleStreamId(1) === ids[1]), true)
      }
      await page.evaluate(async () => {
        const late = new AbortController()
        await player.selectSubtitle(ids[1], 1, late.signal)
        late.abort()
        player.delegateText(true, 1)
        await player.seek(10400n)
      })
      await page.waitForFunction(() => ['en 3', 'fr 3'].every((name, lane) => player.readTextSubtitles(lane).some(cue => cue.text === name)))
      await page.evaluate(() => player.destroy())
    })
}

for (const file of ['captions.ts', 'captions.mp4']) {
  test(file + ' receives line 21 and DTVCC from video SEI, even before a sought keyframe', { timeout: 60000 }, async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin)
    const tracks = await page.evaluate(async file => {
      const player = window.player = new AVPlayer({
        container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
        delegateClosedCaptions: true, checkUseMSE: () => false, enableHardware: false, enableWebCodecs: false, enableWebGPU: false
      })
      window.services = []
      player.on(AVPlayer.Events.SUBTITLE_STREAMS_CHANGE, () => {
        services.push(player.getSubtitleStreams().map(track => track.captionService))
      })
      await player.load(location.origin + '/' + file)
      const tracks = player.getSubtitleStreams()
      const a = tracks.find(track => track.captionService === 'CC1')
      const b = tracks.find(track => track.captionService === 'SERVICE9')
      if (a && b) await player.play({ video: true, audio: false, subtitleStreamId: a.id, secondarySubtitleStreamId: b.id })
      return tracks
    }, file)
    assert.deepEqual(tracks.map(track => track.captionService).sort(), ['CC1', 'SERVICE9'])
    assert.ok(tracks.every(track => track.bitmapSubtitle && track.subtitleSupported && track.hearingImpaired))
    assert.equal(new Set(tracks.map(track => track.id)).size, 2)
    await page.waitForFunction(() => Number(player.currentTime) > 400)
    await page.evaluate(() => player.pause())
    async function read(slot, digital, n) {
      const expected = digital ? show(49 + n)
        : [pair(0x14, 0x20), pair(0x41, 49 + n), pair(0x14, 0x2f)].flatMap(unit => unit.slice(1))
      const actual = await page.evaluate(async ({ slot, time }) => {
        let header, generation = -1
        for (let i = 0; i < 250; i++) {
          const update = player.readBitmapSubtitles(generation, slot)
          if (update) {
            if (update.invalid) throw Error('Invalid closed captions')
            generation = update.generation
            if (update.header) header = [...update.header]
            const at = update.packets.filter(item => Math.abs(item.time - time) <= 1)
            if (at.length) return [update.format, header[0], at.map(item => [...item.data])]
          }
          await new Promise(resolve => setTimeout(resolve, 16))
        }
        throw Error('Missing CC data at ' + time + ' for slot ' + slot)
      }, { slot, time: 83 + n * 6000 })
      assert.deepEqual(actual, [digital ? 'cea708' : 'cea608', digital ? 9 : 1, [expected]])
    }
    await read(0, false, 0)
    await read(1, true, 0)
    await page.evaluate(() => player.swapSubtitles())
    for (const [timestamp, n] of [[14450, 2], [8450, 1], [2450, 0]]) {
      await page.evaluate(timestamp => player.seek(BigInt(timestamp)), timestamp)
      await read(0, true, n)
      await read(1, false, n)
    }
    await page.evaluate(async () => {
      await player.setSubtitleEnable(false)
      if (player.readBitmapSubtitles(-1)) throw Error('Released cursor still readable')
      await player.setSubtitleEnable(true)
    })
    await read(0, true, 0)
    const all = await page.evaluate(() => services)
    assert.equal(all.filter(list => list.includes('SERVICE21')).length, 1)
    assert.deepEqual(all.at(-1).sort(), ['CC1', 'SERVICE21', 'SERVICE9'])
    await page.evaluate(() => player.destroy())
    assert.deepEqual(errors, [])
  })
}

test('DVB Teletext pages share the service bytes across swaps and keyframe seeks', { timeout: 60000 }, async t => {
  const page = await browser.newPage()
  t.after(() => page.close())
  page.on('pageerror', error => t.diagnostic(error.stack))
  await page.goto(origin)
  const tracks = await page.evaluate(async () => {
    const player = window.player = new AVPlayer({
      container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
      delegateTeletextSubtitles: true, checkUseMSE: () => false, enableHardware: false, enableWebCodecs: false, enableWebGPU: false
    })
    await player.load(location.origin + '/teletext.ts')
    const tracks = player.getSubtitleStreams()
    if (tracks.length === 2) await player.play({
      video: true, audio: false, subtitleStreamId: tracks[0].id, secondarySubtitleStreamId: tracks[1].id
    })
    return tracks
  })
  assert.deepEqual(tracks.map(track => [track.language, track.teletextPage, track.hearingImpaired]),
    [['eng', 888, false], ['fra', 234, true]])
  assert.ok(tracks.every(track => track.bitmapSubtitle && track.subtitleSupported))
  await page.waitForFunction(() => Number(player.currentTime) > 400)
  await page.evaluate(() => player.pause())
  async function expectPage(slot, second, pts) {
    const actual = await page.evaluate(async ({ slot, pts }) => {
      let header, generation = -1
      for (let i = 0; i < 250; i++) {
        const update = player.readBitmapSubtitles(generation, slot)
        if (update) {
          if (update.invalid || update.format !== 'teletext') throw Error('Invalid Teletext update')
          generation = update.generation
          if (update.header) header = [...update.header]
          const cue = update.packets.find(item => item.time === pts)
          if (cue) return [header, update.language, [...cue.data]]
          if (update.ended) break
        }
        await new Promise(resolve => setTimeout(resolve, 16))
      }
      throw Error('Missing Teletext data at ' + pts)
    }, { slot, pts })
    assert.deepEqual(actual, [second ? [42, 0x34] : [16, 0x88], second ? 'fra' : 'eng', [...teletextData]])
  }
  await expectPage(0, false, 100)
  await expectPage(1, true, 100)
  await page.evaluate(() => player.swapSubtitles())
  await page.evaluate(() => player.seek(7450n))
  await expectPage(0, true, 6100)
  await expectPage(1, false, 6100)
  await page.evaluate(() => player.destroy())
})

test('one TS PID exposes independently timed, selectable ARIB languages', { timeout: 60000 }, async t => {
  const page = await browser.newPage()
  t.after(() => page.close())
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) t.diagnostic(message.text()) })
  page.on('pageerror', error => t.diagnostic(error.stack))
  await page.goto(origin)
  const tracks = await page.evaluate(async () => {
    const player = window.player = new AVPlayer({
      container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
      delegateAribSubtitles: true, checkUseMSE: () => false, enableHardware: false, enableWebCodecs: false, enableWebGPU: false
    })
    await player.load(location.origin + '/arib.ts')
    const tracks = player.getSubtitleStreams()
    if (tracks.length === 2) await player.play({
      video: true, audio: false, subtitleStreamId: tracks[0].id, secondarySubtitleStreamId: tracks[1].id
    })
    return tracks
  })
  assert.deepEqual(tracks.map(track => track.language), ['jpn', 'por'])
  assert.ok(tracks.every(track => track.bitmapSubtitle && track.subtitleSupported))
  await page.waitForFunction(() => Number(player.currentTime) > 400)
  await page.evaluate(() => player.pause())
  async function expectGroup(slot, tag, pts) {
    const actual = await page.evaluate(async ({ slot, pts }) => {
      let header, generation = -1
      for (let i = 0; i < 250; i++) {
        const update = player.readBitmapSubtitles(generation, slot)
        if (update) {
          if (update.invalid || update.format !== 'arib') throw Error('Invalid B24 update')
          generation = update.generation
          if (update.header) header = [...update.header.subarray(0, 3)]
          const cue = update.packets.find(item => item.time === pts)
          if (cue) return [header, [...cue.data]]
          if (update.ended) break
        }
        await new Promise(resolve => setTimeout(resolve, 16))
      }
      throw Error('Missing B24 group at ' + pts)
    }, { slot, pts })
    assert.deepEqual(actual, [[tag, 0, 0], [...statement(tag, tag ? '\fOlá' : '\f日本語')]])
  }
  await expectGroup(0, 0, 100)
  await expectGroup(1, 3, 200)
  await page.evaluate(() => player.swapSubtitles())
  // Both statements start before the video keyframe at seven seconds.
  await page.evaluate(() => player.seek(7450n))
  await expectGroup(0, 3, 6200)
  await expectGroup(1, 0, 6100)
  await page.evaluate(() => player.seek(0n))
  await expectGroup(0, 3, 200)
  await expectGroup(1, 0, 100)
  await page.evaluate(() => player.destroy())
})

test('AVI DXSB and DXSA use packet clocks through independent seeks and reopening the disabled stream',
  { timeout: 75000 }, async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) t.diagnostic(message.text()) })
    page.on('pageerror', error => t.diagnostic(error.stack))
    await page.goto(origin)
    const tracks = await page.evaluate(async () => {
      const player = window.player = new AVPlayer({
        container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
        delegateXsubSubtitles: true, checkUseMSE: () => false, enableHardware: false, enableWebCodecs: false, enableWebGPU: false
      })
      await player.load(location.origin + '/subtitles.avi')
      const tracks = player.getSubtitleStreams()
      await player.play({ video: true, audio: false, subtitleStreamId: tracks[0].id, secondarySubtitleStreamId: tracks[1].id })
      return tracks
    })
    assert.deepEqual(tracks.map(track => track.language), ['en', 'fr'])
    assert.ok(tracks.every(track => track.bitmapSubtitle && track.subtitleSupported))
    await page.waitForFunction(() => Number(player.currentTime) > 400)
    await page.evaluate(() => player.pause())
    async function expectFrame(slot, tag, time, duration) {
      const answer = await page.evaluate(async ({ slot, time }) => {
        let header, generation = -1
        for (let i = 0; i < 250; i++) {
          const update = player.readBitmapSubtitles(generation, slot)
          if (update) {
            if (update.invalid || update.format !== 'xsub') throw Error('Invalid XSUB update')
            generation = update.generation
            if (update.header) header = update.header
            const cue = update.packets.find(cue => cue.time === time)
            if (cue) return {
              tag: String.fromCharCode(...header.subarray(0, 4)),
              width: new DataView(header.buffer).getUint32(4, true), height: new DataView(header.buffer).getUint32(8, true),
              duration: cue.duration, alpha: header[3] === 65 ? [...cue.data.subarray(53, 57)] : null
            }
            if (update.ended) break
          }
          await new Promise(resolve => setTimeout(resolve, 16))
        }
        throw Error('Missing XSUB display at ' + time)
      }, { slot, time })
      assert.deepEqual(answer, { tag, width: 320, height: 180, duration, alpha: tag === 'DXSA' ? [0, 109, 245, 255] : null })
    }
    await expectFrame(0, 'DXSB', 250, 8550)
    await expectFrame(1, 'DXSA', 250, 8550)
    await page.evaluate(() => player.setSubtitleEnable(false))
    await page.evaluate(() => player.seek(12500n))
    await expectFrame(1, 'DXSA', 9125, 7775)
    assert.equal(await page.evaluate(() => player.readBitmapSubtitles(-1)), null)
    await page.evaluate(() => player.setSubtitleEnable(true))
    await expectFrame(0, 'DXSB', 9125, 7775)
    await page.evaluate(async () => {
      player.setSubtitleDelay(5000, 1)
      await player.setSubtitleEnable(true, 1)
      await player.swapSubtitles()
    })
    await expectFrame(0, 'DXSA', 250, 8550)
    await page.evaluate(() => player.seek(6500n))
    await expectFrame(0, 'DXSA', 250, 8550)
    await expectFrame(1, 'DXSB', 250, 8550)
    await page.evaluate(() => player.destroy())
  })

for (const file of ['timed.mp4', 'periods.mpd']) {
  test(file + ' preserves document bytes and track clocks for paired host renderers', { timeout: 60000 }, async t => {
    const page = await browser.newPage()
    t.after(() => page.close())
    page.on('pageerror', error => t.diagnostic(error.message))
    await page.goto(origin)
    const formats = await page.evaluate(async file => {
      const player = window.player = new AVPlayer({
        container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
        checkUseMSE: () => true, enableHardware: false, enableWebCodecs: false, enableWebGPU: false,
        delegateDocumentSubtitles: true
      })
      await player.load(location.origin + '/' + file, { isLive: false })
      const [a, b] = player.getSubtitleStreams()
      await player.play({ video: true, audio: false, subtitle: true, preferMSE: true,
        subtitleStreamId: a.id, secondarySubtitleStreamId: b.id })
      window.documents = {}
      window.readSlot = (slot, target) => {
        let s = window.documents[slot]
        const update = player.readDocumentSubtitles(s?.generation ?? -1, slot)
        if (update) {
          if (update.invalid) throw Error('Invalid document update')
          if (!s || update.generation !== s.generation) s = window.documents[slot] = {
            generation: update.generation, packets: [], header: update.header?.length, timescale: update.layout?.timescale
          }
          for (const packet of update.packets) {
            const data = packet.data
            const text = update.format === 'ttml' ? new TextDecoder().decode(data)
              : new TextDecoder().decode(data.slice(2, 2 + new DataView(data.buffer).getUint16(0)))
            s.packets.push({ time: packet.time, duration: packet.duration, text, offset: packet.offset ?? 0 })
          }
        }
        return s?.packets.find(p => p.time <= target && p.time + p.duration > target)
      }
      return [0, 1].map(slot => player.getDocumentSubtitleFormat(slot) ?? null)
    }, file)
    const dash = file.endsWith('.mpd')
    assert.deepEqual(formats, dash ? [null, 'ttml'] : ['tx3g', 'tx3g'])
    await page.waitForFunction(() => Number(player.currentTime) > 100)
    await page.evaluate(() => player.pause())
    if (dash) await page.evaluate(() => player.delegateText(true))
    for (const position of dash ? [1200, 10400, 3800] : [1200, 10400, 3800, 3000, 16300, 800]) {
      await page.evaluate(async ms => {
        if (await player.seek(BigInt(ms)) < 0n) throw Error('seek failed')
      }, position)
      const n = Math.floor(position / 3000)
      try {
        await page.waitForFunction(({ position, dash, n }) => {
          const second = readSlot(1, position)
          return second?.text.includes('fr ' + n) && (dash
            ? player.readTextSubtitles(0, position).some(cue => cue.text.includes('en ' + n))
            : readSlot(0, position)?.text.includes('en ' + n))
        }, { position, dash, n }, { timeout: 6000 })
      }
      catch (error) {
        t.diagnostic(JSON.stringify({ position, documents: await page.evaluate(() => window.documents) }))
        throw error
      }
      const result = await page.evaluate(position => ({
        header: documents[1].header, timescale: documents[1].timescale, packet: readSlot(1, position),
        bitmap: player.readBitmapSubtitles(-1, 1), cues: player.readTextSubtitles(1, position)
      }), position)
      assert.equal(result.packet.time, n * 3000)
      assert.equal(result.packet.duration, 3000)
      assert.equal(result.bitmap, null)
      assert.deepEqual(result.cues, [])
      if (dash) {
        assert.equal(result.packet.offset, n >= 3 ? 7000 : 0)
        assert.match(result.packet.text, /^<tt .*<\/tt>$/s)
      }
      else {
        assert.ok(result.header >= 30 && result.timescale > 0)
      }
    }
    if (!dash) {
      // Re-read an earlier sample while paused, then seek through the same
      // boundary with the delay already active on only the second track.
      await page.evaluate(() => player.seek(10400n))
      await page.waitForFunction(() => readSlot(1, 10400)?.text === 'fr 3')
      await page.evaluate(async () => {
        player.setSubtitleDelay(5000, 1)
        await player.setSubtitleEnable(true, 1)
      })
      await page.waitForFunction(() => readSlot(1, 5400)?.text === 'fr 1' && readSlot(0, 10400)?.text === 'en 3')
      await page.evaluate(() => player.seek(8000n))
      await page.waitForFunction(() => readSlot(1, 3000)?.text === 'fr 1' && readSlot(0, 8000)?.text === 'en 2')
      await page.evaluate(async () => {
        player.setSubtitleDelay(0, 1)
        await player.setSubtitleEnable(true, 1)
      })
      await page.waitForFunction(() => readSlot(1, 8000)?.text === 'fr 2')
    }
    await page.evaluate(() => player.swapSubtitles())
    assert.equal(await page.evaluate(() => player.getDocumentSubtitleFormat()), dash ? 'ttml' : 'tx3g')
    await page.evaluate(() => player.destroy())
  })
}

test('a late audio stream does not stall the video and two subtitle clocks on repeated seeks', { timeout: 50000 }, async t => {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.goto(origin)
  await page.evaluate(async () => {
    const player = window.player = new AVPlayer({
      container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
      checkUseMSE: () => false, enableHardware: false, enableWebCodecs: false, enableWebGPU: false
    })
    await player.load(location.origin + '/late.mkv', { isLive: false })
    const [first, second] = player.getSubtitleStreams()
    await player.play({ video: true, audio: true, subtitle: true, subtitleStreamId: first.id, secondarySubtitleStreamId: second.id })
    player.delegateText(true)
    player.delegateText(true, 1)
  })
  await page.waitForFunction(() => Number(player.currentTime) > 100)
  for (const target of [4200, 1300]) {
    const result = await page.evaluate(async target => {
      const start = performance.now()
      const status = await player.seek(BigInt(target))
      return { status: Number(status), elapsed: performance.now() - start, time: Number(player.currentTime) }
    }, target)
    t.diagnostic(JSON.stringify(result))
    assert.ok(result.status >= 0 && result.elapsed < 6000 && result.time < 11000)
    await page.waitForFunction(id => ['en', 'fr'].every((lang, slot) =>
      player.readTextSubtitles(slot).some(cue => cue.text.includes(lang + ' ' + id))), Math.floor(target / 3000), { timeout: 2000 })
  }
  await page.evaluate(() => player.destroy())
})

for (const [file, mse] of [['movie.mkv', false], ['movie.mkv', true], ['movie.m3u8', true], ['movie.mpd', true],
  ['restart.m3u8', true], ['periods.mpd', true]]) {
  test(file + (mse ? ' MediaSource' : ' software') + ' shares one clock between independently selected subtitles',
    { timeout: 75000 }, async t => {
      const page = await browser.newPage()
      t.after(() => page.close())
      reads.length = 0
      page.on('console', message => { if (['error', 'warning'].includes(message.type())) t.diagnostic(message.text()) })
      page.on('pageerror', error => t.diagnostic(error.stack))
      await page.goto(origin)
      const tracks = await page.evaluate(async ({ file, mse }) => {
        const player = window.player = new AVPlayer({
          container: document.querySelector('#surface'), wasmBaseUrl: location.origin + '/dist',
          checkUseMSE: () => mse, enableHardware: false, enableWebCodecs: false, enableWebGPU: false
        })
        await player.load(location.origin + '/' + file, {
          isLive: false, externalSubtitles: file.endsWith('.mkv') ? [{ source: location.origin + '/side.vtt', title: 'Side' }] : []
        })
        const tracks = player.getSubtitleStreams()
        await player.play({ video: true, audio: false, subtitle: true, preferMSE: mse, subtitleStreamId: tracks[0].id,
          secondarySubtitleStreamId: tracks[1].id })
        player.delegateText(true)
        player.delegateText(true, 1)
        return tracks
      }, { file, mse })
      t.diagnostic(JSON.stringify(tracks))
      assert.equal(await page.evaluate(() => player.isMSE()), mse)
      assert.equal(new Set(tracks.map(track => track.id)).size, tracks.length)
      await page.waitForFunction(() => Number(player.currentTime) > 100)
      await page.evaluate(() => player.pause())
      const expectPair = async (left, right) => {
        try {
          await page.waitForFunction(([a, b]) => [a, b].every((label, slot) => {
            const cues = player.readTextSubtitles(slot)
            return label == null ? !cues.length : cues.some(cue => cue.text.includes(label))
          }), [left, right], { timeout: 7000 })
        }
        catch (error) {
          t.diagnostic(JSON.stringify({ reads, expected: [left, right], observed: await page.evaluate(() => ({
            time: Number(player.currentTime), tracks: [0, 1].map(i => ({ id: player.getSelectedSubtitleStreamId(i),
              events: player.readTextSubtitles(i, Number(player.currentTime), 6000) }))
          })) }))
          throw error
        }
      }
      const seek = ms => page.evaluate(async ms => { if (await player.seek(BigInt(ms)) < 0n) throw Error('seek failed') }, ms)
      await expectPair('en 0', 'fr 0')
      if (file === 'movie.mkv') {
        // Hold the real demuxer port for the third track. A worker can report
        // the failed second connection as a numeric result instead of throwing.
        // Neither live lane may be retired in favor of a disconnected port.
        const conflict = await page.evaluate(async () => {
          const styled = player.getSubtitleStreams().find(track => track.styledSubtitle)
          const channel = new MessageChannel()
          const demux = AVPlayer.DemuxerThread
          const held = await demux.connectStreamTask.transfer(channel.port1)
            .invoke(player.taskId, styled.index, channel.port1, player.currentTime)
          if (held !== true) throw Error('Could not reserve the subtitle port')
          try {
            let rejected = false
            try { await player.selectSubtitle(styled.id) }
            catch { rejected = true }
            return { rejected, tracks: [0, 1].map(slot => player.getSelectedSubtitleStreamId(slot)) }
          }
          finally {
            await demux.disconnectSubtitle(player.taskId, styled.index)
            channel.port2.close()
          }
        })
        assert.deepEqual(conflict, { rejected: true, tracks: [tracks[0].id, tracks[1].id] })
        await expectPair('en 0', 'fr 0')
        const recovery = await page.evaluate(async () => {
          const before = player.getStatus()
          const fail = () => { throw Error('interrupted during seek') }
          player.on('seeking', fail)
          let failed
          try { failed = (await player.seek(3500n)) < 0n }
          finally { player.off('seeking', fail) }
          const rates = [0.1, 16, 1].map(value => { player.setPlaybackRate(value); return player.getPlaybackRate() })
          return { failed, restored: player.getStatus() === before, rates }
        })
        assert.deepEqual(recovery, { failed: true, restored: true, rates: [0.3, 15, 1] })
      }
      if (file === 'restart.m3u8') {
        await seek(3500)
        await page.waitForFunction(() => player.readTextSubtitles(0, 6500).some(cue => cue.text === 'en 2'))
        assert.deepEqual(await page.evaluate(() => player.readTextSubtitles(0, 3500).map(cue => cue.text)), ['en 0', 'Other speaker'])
      }
      await seek(10400)
      await expectPair('en 3', 'fr 3')
      await page.evaluate(async () => { player.setSubtitleDelay(3200, 1); await player.setSubtitleEnable(true, 1) })
      await expectPair('en 3', 'fr 2')
      await page.evaluate(() => player.swapSubtitles())
      await expectPair('fr 2', 'en 3')
      assert.deepEqual(await page.evaluate(() => [player.getSubtitleDelay(), player.getSubtitleDelay(1)]), [3200, 0])
      await page.evaluate(() => player.setSubtitleEnable(false))
      await expectPair(null, 'en 3')
      await page.evaluate(async () => {
        await player.selectSubtitle(player.getSelectedSubtitleStreamId(), 1)
        player.delegateText(true, 1)
      })
      await expectPair(null, 'fr 3')
      await page.evaluate(async id => {
        player.setSubtitleDelay(0)
        await player.selectSubtitle(id)
        player.delegateText(true)
      }, tracks[0].id)
      await seek(1500)
      await expectPair('en 0', 'fr 0')
      if (file.endsWith('.mkv')) {
        await page.evaluate(async id => {
          await player.selectSubtitle(id, 1)
          player.delegateText(true, 1)
        }, tracks.find(track => track.title === 'Side').id)
        await expectPair('en 0', 'Side caption')
        assert.deepEqual(await page.evaluate(() => {
          const event = player.readTextSubtitles(1)[0], vtt = event.cue
          return [event.start, event.end, vtt.id, vtt.vertical, vtt.position, vtt.size, vtt.line, vtt.snapToLines, vtt.align]
        }), [0, 8275, 'East', 'rl', 60, 55, 35, false, 'end'])
        // A paused, previously delegated track may have consumed its entire
        // queue. The original caption must be present in this same call.
        assert.equal(await page.evaluate(() => {
          player.delegateText(false, 1)
          const line = document.querySelector('.ASS-dialogue')
          return line?.textContent === 'Side caption' && getComputedStyle(line).writingMode === 'vertical-rl'
        }), true)
        await page.evaluate(async () => { player.setSubtitleDelay(-8000, 1); await player.setSubtitleEnable(true, 1) })
        await page.locator('.ASS-dialogue').filter({ hasText: 'Next caption' }).waitFor({ timeout: 5000 })
        await page.evaluate(async () => {
          player.delegateText(true, 1)
          player.setSubtitleDelay(0, 1)
          await player.setSubtitleEnable(true, 1)
        })
        await seek(8400)
        await page.waitForFunction(() => player.readTextSubtitles(1, 8400, 350, 350).length === 2, null, { timeout: 5000 })
        assert.deepEqual(await page.evaluate(() => player.readTextSubtitles(1, 8400, 350, 350).map(cue => cue.cue.id)), ['East', 'West'])
        assert.deepEqual(await page.evaluate(() => player.readTextSubtitles(1, 8400)), [])
        await page.evaluate(async id => {
          await player.selectSubtitle(id)
          player.delegateAss(true)
        }, tracks.find(track => track.styledSubtitle).id)
        await page.waitForFunction(() => player.readAssDialogues(-1, 0)?.dialogues.includes('Styled line'))
        await page.evaluate(() => player.setSubtitleEnable(false, 1))
        assert.ok(await page.evaluate(() => player.readAssDialogues(-1, 0).dialogues.includes('Styled line')))
      }
      else if (file === 'periods.mpd') {
        assert.ok(reads.includes('period-1-1.ttml') && reads.includes('period-1-1.vtt'))
      }
      else if (file === 'restart.m3u8') {
        assert.ok(reads.includes('restart-3.vtt') && reads.includes('fr-4.vtt'))
      }
      else {
        for (const language of ['en', 'fr']) assert.ok(reads.some(name => name === language + '-4.vtt'))
      }
      assert.equal(await page.evaluate(() => AVPlayer.Instances.length), 1)
      await page.evaluate(() => player.destroy())
      assert.equal(await page.evaluate(() => AVPlayer.Instances.length), 0)
    })
}
