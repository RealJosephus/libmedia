import assert from 'node:assert/strict'
import test from 'node:test'
import { deflateSync } from 'node:zlib'
import { discontinuityOffset, subtitleLine, SubtitleOverlap } from '../packages/avformat/src/formats/subtitleSegment.ts'
import SubtitleSegmentIndex from '../packages/avpipeline/src/SubtitleSegmentIndex.ts'
import { bindSubtitlePeriod, sameSubtitle } from '../packages/avprotocol/src/dash/subtitlePeriod.ts'
import { SubtitlePlaylistClock } from '../packages/avnetwork/src/ioLoader/hlsSegment.ts'
import { decodeSubtitleData, subtitleEncodings } from '../packages/avformat/src/formats/matroska/subtitleCompression.ts'
import TextSubtitleBuffer from '../packages/avplayer/src/subtitle/TextSubtitleBuffer.ts'
import AssDialogueBuffer from '../packages/avplayer/src/subtitle/AssDialogueBuffer.ts'
import BitmapSubtitleBuffer from '../packages/avplayer/src/subtitle/BitmapSubtitleBuffer.ts'
import SubtitlePacketHistory from '../packages/avpipeline/src/SubtitlePacketHistory.ts'
import { subtitlesAtSeek } from '../packages/avformat/src/formats/matroska/subtitleCues.ts'
import { xsubTimes, xsubWindow } from '../packages/avformat/src/formats/avi/xsub.ts'
import { timestampOffset, mapInlineTimes, mp4Cues, webmCue } from '../packages/avformat/src/formats/webvtt/cues.ts'

test('read-ahead never changes a cue clock or joins an unterminated UTF-8 line to the next subtitle header', async () => {
  const segments = new SubtitleSegmentIndex()
  const first = { id: 'a', offsetMs: 0 }, second = { id: 'b', offsetMs: 3000 }
  const bytes = Buffer.from('一句')
  const chunks = [[bytes.subarray(0, 4), first], [bytes.subarray(4), first],
    [Buffer.from('WEBVTT\r'), second], [Buffer.from('\n\n'), second]]
  let pos = 0, pointer = 0, data = Buffer.alloc(0)
  const reader = {
    getPos: () => BigInt(pos),
    getBuffer: () => data,
    getPointer: () => pointer,
    remainingLength: () => data.length - pointer,
    flush: () => {
      const [next, info] = chunks.shift()
      data = next
      pointer = 0
      segments.append(next.length, info)
    },
    readBuffer(count) {
      const result = data.subarray(pointer, pointer + count)
      this.skip(count)
      return result
    },
    readUint8() { return this.readBuffer(1)[0] },
    peekUint8() {
      if (!this.remainingLength()) this.flush()
      return data[pointer]
    },
    skip(n) { pointer += n; pos += n }
  }
  const context = { ioReader: reader, subtitleSegmentAt: p => segments.at(p) }
  assert.equal(await subtitleLine(context, () => false), '一句')
  assert.equal(segments.at(0n).until, 6n)
  assert.equal(await subtitleLine(context, () => false), 'WEBVTT')
  assert.equal(segments.at(6n).offsetMs, 3000)
  assert.equal(await subtitleLine(context, () => false), '')
  segments.reset(9100n)
  segments.append(8, first)
  assert.equal(segments.at(9100n).id, 'a')
})

test('HLS captions preserve the discontinuity epoch, absolute cues and overlapping voices in a moving window', () => {
  const clock = new SubtitlePlaylistClock()
  const parts = [0, 1, 2, 3].map(i => ({ mediaSequenceExact: String(i), duration: 3, discontinuity: i === 1,
    discontinuitySequence: i ? 4 : 3 }))
  const first = clock.read(parts, parts[0])
  const second = clock.read(parts, parts[1])
  const third = clock.read(parts.slice(1), parts[2])
  assert.equal(third.startMs, 6000)
  assert.equal(third.discontinuityMs, 3000)
  assert.equal(discontinuityOffset(third, 3000n, 6000n), 3000n)
  assert.equal(discontinuityOffset(third, 6000n, 9000n), 0n)
  const overlap = new SubtitleOverlap()
  for (const [segment, expected] of [[first, false], [second, true], [third, true]]) {
    for (const voice of ['voice 1', 'voice 2']) assert.equal(overlap.repeated(segment, 0n, 8100n, voice), expected)
  }
  assert.equal(overlap.repeated(third, 0n, 8100n, 'voice 1', 'line:10%'), false)
})

test('DASH clock and initialization follow each Period and presentationTimeOffset without merging unrelated tracks', () => {
  const track = { id: 'en', lang: 'en', mimeType: 'application/mp4', codecs: 'wvtt', initSegment: 'next.mp4',
    mediaSegments: [{ start: 10, end: 13, idx: 4, url: 'caption.m4s' }] }
  bindSubtitlePeriod(track, 30, 12, 10, true)
  const part = track.mediaSegments[0]
  assert.deepEqual([part.start, part.end, part.clock.offsetMs, part.initialization], [30, 33, 20000, 'next.mp4'])
  assert.ok(sameSubtitle(track, { ...track, initSegment: 'earlier.mp4' }))
  assert.ok(!sameSubtitle(track, { ...track, lang: 'de' }))
  assert.ok(!sameSubtitle(track, { ...track, codecs: 'stpp' }))
  const file = { file: 'cc.vtt', mimeType: 'text/vtt' }
  bindSubtitlePeriod(file, 18, 12, 0, false)
  assert.deepEqual([file.mediaSegments[0].start, file.mediaSegments[0].end], [18, 30])
})

test('Matroska seek replays only the missing prefix before the pending and ordinary demux windows', () => {
  const cues = [
    { time: 0n, pos: [{ track: 1, pos: 100n, relative: 1n, duration: 2000n }] },
    { time: 2000n, pos: [{ track: 1, pos: 110n, relative: 2n, duration: 3000n }] },
    { time: 5000n, pos: [{ track: 1, pos: 120n, relative: 3n, duration: 4000n }] }
  ]
  const pending = [{ track: 1, time: 2000n, duration: 3000n, cluster: 110n, relative: 2n }]
  const plan = subtitlesAtSeek(cues, new Set([1]), 6000n, 120n, new Set(), new Map([[1, 5000n]]), new Set(), pending)
  assert.deepEqual(plan.blocks.map(cue => cue.time), [0n])
  const pgs = subtitlesAtSeek(cues, new Set([1]), 6000n, 120n, new Set([1]), new Map(), new Set([1]), pending)
  assert.deepEqual(pgs.history.get(1).map(cue => cue.time), [0n])
  assert.deepEqual(pgs.blocks, [])
})

test('compressed Matroska subtitle blocks honor encoding order, private scope, corruption and expansion limits', async () => {
  const frame = Buffer.from([0x16, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0x80])
  const entries = subtitleEncodings([
    { order: 0, compression: { algo: 3, settings: { data: frame.subarray(0, 3) } } },
    { order: 2, compression: {} },
    { order: 1, scope: 2, compression: { algo: 0 } }
  ])
  const packed = deflateSync(frame.subarray(3))
  assert.deepEqual(Buffer.from(await decodeSubtitleData(packed, entries, 1)), frame)
  assert.equal(Buffer.from(await decodeSubtitleData(deflateSync('palette'), entries, 2)).toString(), 'palette')
  assert.equal(await decodeSubtitleData(packed.subarray(0, 4), entries, 1), null)
  assert.equal(await decodeSubtitleData(deflateSync(Buffer.alloc(131072)), entries, 1, 1024), null)
  assert.equal(subtitleEncodings([{ compression: { algo: 2 } }]), null)
  assert.equal(subtitleEncodings([{ compression: {} }, { compression: {} }]), null)
  assert.equal(subtitleEncodings([{ type: 1, encryption: { algo: 5 } }]), null)
  assert.deepEqual(Buffer.from(await decodeSubtitleData(packed, entries, 1)), frame)
})

test('history and lookahead retain both sides of a short gap without changing actual end times', () => {
  const view = new TextSubtitleBuffer()
  view.append(200n, 700n, 'leaving', true, 0n, 'vertical:rl position:45%', 'left')
  view.append(1300n, 500n, 'entering', false, 0n)
  assert.deepEqual(view.read(900), [])
  const both = view.read(1100, 200, 350)
  assert.equal(view.read(1250, 200, 350), both)
  assert.deepEqual(both.map(cue => cue.text), ['leaving', 'entering'])
  assert.deepEqual([both[0].identifier, both[0].settings, both[0].end], ['left', 'vertical:rl position:45%', 900])
  assert.deepEqual(view.read(1250.1, 200, 350).map(cue => cue.text), ['entering'])
  assert.deepEqual(view.read(1200), [])
  assert.deepEqual(view.read(1200, 0, 350).map(cue => cue.text), ['leaving'])
})

test('WebVTT timestamp maps preserve inline word times across local offsets and 33-bit MPEG clock wraps', () => {
  const offset = timestampOffset('Kind: captions\nX-TIMESTAMP-MAP= MPEGTS:900000, LOCAL:00:00:02.500')
  assert.equal(offset, 7500n)
  assert.equal(mapInlineTimes('<b>first</b><00:03.250> word', offset), '<b>first</b><00:00:10.750> word')
  const wrap = 1n << 33n
  assert.equal(timestampOffset('X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:90000', wrap / 90n), wrap / 90n + 1000n)
  assert.equal(timestampOffset('X-TIMESTAMP-MAP=LOCAL:invalid,MPEGTS:1'), null)
  assert.equal(timestampOffset('X-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:' + wrap), null)
})

test('simultaneous ISO-BMFF and WebM WebVTT cues preserve the right settings, identifiers and line breaks', () => {
  const box = (tag, ...parts) => {
    const data = Buffer.concat([Buffer.alloc(8), ...parts.map(part => Buffer.from(part))])
    data.writeUInt32BE(data.length)
    data.write(tag, 4)
    return data
  }
  const bytes = Buffer.concat([box('vttc', box('iden', 'A'), box('sttg', 'line:32%'), box('payl', 'First\nline')),
    box('vttc', box('payl', 'Second'), box('sttg', 'vertical:lr')), box('vtte')])
  const text = event => [event.identifier?.toString(), event.settings?.toString(), event.text.toString()]
  assert.deepEqual(mp4Cues(bytes).map(text), [['A', 'line:32%', 'First\nline'], [undefined, 'vertical:lr', 'Second']])
  assert.deepEqual(text(webmCue(Buffer.from('A\r\nline:32%\nFirst\nline'))), ['A', 'line:32%', 'First\nline'])
  assert.equal(webmCue(Buffer.from('malformed')), null)
  assert.deepEqual(mp4Cues(box('vtte')), [])
  assert.deepEqual(mp4Cues(bytes.subarray(0, 25)), [])
  assert.deepEqual(mp4Cues(box('vttc', Buffer.of(0, 0, 0, 3, 112, 97, 121, 108))), [])
})

test('AVI seeks inspect sparse XSUB timestamps without rewinding the video or probing future chunks', async () => {
  const cue = Buffer.from('[00:01:02.113-01:10:00.010]')
  assert.deepEqual(xsubTimes(cue), { start: 62113n, duration: 4137897n })
  assert.equal(xsubTimes(cue.subarray(1)), null)
  assert.equal(xsubTimes(Buffer.from('[00:01:65.000-00:01:65.000]')), null)
  const samples = Array.from({ length: 8192 }, (_, n) => ({ pos: BigInt(n * 64), start: BigInt(n * 4100) }))
  const resume = samples[6000].pos
  let reads = 0
  const timing = async sample => {
    assert.ok(sample.pos < resume)
    reads++
    return { start: sample.start, duration: 3900n }
  }
  assert.deepEqual(await xsubWindow(samples, resume, samples[5997].start + 1350n, timing), { start: 5997, end: 6000 })
  assert.ok(reads < 16)
  assert.deepEqual(await xsubWindow(samples, 0n, 0n, timing), { start: 0, end: 0 })
})

test('two delayed cue windows preserve overlapping text, markup and stable membership between frames', () => {
  const first = new TextSubtitleBuffer(), second = new TextSubtitleBuffer()
  first.append(1000n, 9000n, 'open', false, 0n)
  first.append(1200n, 800n, 'short', false, 0n)
  second.append(1500n, 2400n, '<b>subtitle</b>', true, 0n)
  const visible = first.read(1100, 100)
  assert.deepEqual(visible.map(cue => cue.text), ['open', 'short'])
  assert.equal(first.read(1450, 100), visible)
  assert.deepEqual(second.read(1450), [])
  assert.deepEqual(second.read(1500), [{ start: 1500, end: 3900, text: '<b>subtitle</b>', webvtt: true }])
  assert.deepEqual(first.read(2000).map(cue => cue.text), ['open'])
  assert.deepEqual(first.read(1100, 100), visible)
  first.reset()
  assert.deepEqual(first.read(1450), [])
  assert.equal(second.read(3899).length, 1)
  assert.equal(second.read(3900).length, 0)
})

test('replacing one renderer invalidates its cursor even when both previously read one packet', () => {
  const a = new AssDialogueBuffer(), b = new AssDialogueBuffer()
  a.reset('regular')
  b.reset('bold')
  a.append('line1', 3000n, 0n)
  b.append('line2', 3000n, 0n)
  const previous = a.read(-1, 0)
  assert.equal(b.read(previous.generation, previous.count).header, 'bold')
  const first = new BitmapSubtitleBuffer(), second = new BitmapSubtitleBuffer()
  first.open('pgs')
  second.open('dvb', Uint8Array.of(0, 7, 0, 8))
  second.append(1200n, 0n, Uint8Array.of(0x20, 0, 0x0f))
  const frame = second.read(first.read(-1).generation)
  assert.deepEqual(frame.header, Uint8Array.of(0, 7, 0, 8))
  assert.equal(frame.format, 'dvb')
  assert.equal(frame.packets[0].time, 1200)
})

test('joining an existing media demux preserves independent bitmap epochs and future text', () => {
  const cache = new SubtitlePacketHistory()
  const put = (streamIndex, time, data, duration = 0) => {
    cache.append({ streamIndex, time, data: Uint8Array.from(data), sideData: [] }, BigInt(time), BigInt(duration))
  }
  const epoch = [0x16, 0, 11, 0, 0, 0, 0, 0, 0, 0, 0x80]
  put(1, 0, epoch)
  put(2, 0, [1], 12000)
  put(2, 1000, [2], 500)
  put(1, 2000, epoch)
  put(3, 2500, [0x20, 0, 0x0f, 0x10, 0, 1, 0, 2, 0, 4])
  put(1, 3000, [0x16])
  put(3, 3500, [0x0f, 0x10])
  put(2, 8000, [3], 500)
  put(1, 9000, epoch)
  const times = (stream, format) => cache.replay(stream, 4000n, format).map(packet => packet.time)
  assert.deepEqual(times(1, 'pgs'), [2000, 3000, 9000])
  assert.deepEqual(times(2, 'text'), [0, 8000])
  assert.deepEqual(times(3, 'dvb'), [2500, 3500])
  cache.clear()
  assert.deepEqual(times(2, 'text'), [])
  const bounded = new SubtitlePacketHistory(2)
  for (const n of [1, 2, 3]) bounded.append({ streamIndex: 1, data: Uint8Array.of(n), sideData: [] }, 0n, 50n)
  assert.deepEqual(bounded.replay(1, 0n, 'text').map(item => item.data[0]), [2, 3])
})

test('delayed Matroska cues span the selected keyframe independently of the bitmap acquisition chain', () => {
  const cues = [
    { time: 0n, pos: [{ track: 1, pos: 100n, relative: 1n, duration: 6000n }, { track: 2, pos: 100n, relative: 80n }] },
    { time: 6000n, pos: [{ track: 1, pos: 150n, relative: 2n, duration: 1200n }] },
    { time: 6500n, pos: [{ track: 2, pos: 160n, relative: 2n }] },
    { time: 7000n, pos: [{ track: 1, pos: 200n, relative: 3n }] }
  ]
  const plan = subtitlesAtSeek(cues, new Set([1, 2]), 8000n, 200n, new Set([2]), new Map([[1, 2500n]]), new Set([2]))
  assert.deepEqual(plan.blocks.filter(block => block.track === 1).map(block => block.time), [0n, 6000n])
  assert.deepEqual(plan.history.get(2).map(block => block.time), [0n, 6500n])
  assert.equal(plan.cluster, 200n)
})
