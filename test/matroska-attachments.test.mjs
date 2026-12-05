import assert from 'node:assert/strict'
import test from 'node:test'
import { isFontAttachment, readAttachmentData, restoreNonFontAttachments } from '../packages/avformat/src/formats/matroska/attachmentData.ts'

function reader(start = 4n) {
  let at = start
  const reads = [], seeks = [], skips = []
  return {
    reads, seeks, skips, getPos: () => at,
    async seek(position) { seeks.push(position); at = position },
    async skip(count) { skips.push(count); at += BigInt(count) },
    async readBuffer(count) {
      reads.push([at, count])
      at += BigInt(count)
      return new Uint8Array(count).fill(42)
    }
  }
}

test('leaves font ranges unread and preserves cover art regardless of Matroska field order', async () => {
  const io = reader()
  const font = { data: await readAttachmentData(io, 1000n, true, true) }
  const cover = { data: await readAttachmentData(io, 8n, true, true) }
  font.name = 'Credits.TTC'
  cover.mime = 'image/jpeg'
  assert.deepEqual(io.reads, [])
  assert.deepEqual(font.data, { pos: 4n, size: 1000n })
  await restoreNonFontAttachments(io, [font, cover])
  assert.deepEqual(io.reads, [[1004n, 8]])
  assert.equal(io.getPos(), 1012n)
  assert.equal(cover.data.data.length, 8)
  assert.ok(isFontAttachment({ mime: 'application/vnd.ms-opentype' }))
  assert.equal(font.data.data, undefined)
})

test('retains stream and default attachment reads and consumes oversized entries without signed truncation', async () => {
  for (const [seekable, defer] of [[false, true], [true, false]]) {
    const io = reader()
    assert.deepEqual((await readAttachmentData(io, 3n, seekable, defer)).data, Uint8Array.of(42, 42, 42))
    assert.deepEqual(io.seeks, [])
  }
  const io = reader()
  const length = 0x80000005n
  const item = await readAttachmentData(io, length, false, false)
  assert.equal(item.size, length)
  assert.equal(io.getPos(), 4n + length)
  assert.deepEqual(io.skips, [0x7fffffff, 6])
  assert.deepEqual(io.reads, [])
})
