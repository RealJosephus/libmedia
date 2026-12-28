import type { Attachment, EbmlBin } from './type'

interface Reader {
  getPos(): bigint
  readBuffer(length: number): Promise<Uint8Array>
  skip(length: number): Promise<void>
  seek(pos: bigint): Promise<void>
}

const eagerLimit = 20n * 1024n * 1024n

export function isFontAttachment(attachment: Attachment) {
  return /\.(ttf|otf|ttc|otc)$/i.test(attachment.name || '')
    || /^(font\/|application\/(?:x-)?(?:font-|truetype|opentype|vnd\.ms-opentype))/i.test(attachment.mime || '')
}

export async function readAttachmentData(reader: Reader, length: bigint, seekable: boolean, defer: boolean): Promise<EbmlBin> {
  const pos = reader.getPos()
  if ((!defer || !seekable) && length < eagerLimit) {
    return { pos, size: length, data: await reader.readBuffer(Number(length)) }
  }
  if (seekable) {
    await reader.seek(pos + length)
  }
  else {
    let remaining = length
    while (remaining > 0n) {
      const count = remaining > 0x7fffffffn ? 0x7fffffffn : remaining
      await reader.skip(Number(count))
      remaining -= count
    }
  }
  return { pos, size: length }
}

// Matroska permits FileData to precede FileName and FileMediaType. Decide
// which seekable payloads to retain after all sibling elements are known.
export async function restoreNonFontAttachments(reader: Reader, attachments: Attachment[]) {
  const resume = reader.getPos()
  try {
    for (const attachment of attachments) {
      const bytes = attachment.data
      if (!bytes || bytes.data || bytes.size >= eagerLimit || isFontAttachment(attachment)) {
        continue
      }
      await reader.seek(bytes.pos)
      bytes.data = await reader.readBuffer(Number(bytes.size))
    }
  }
  finally {
    if (reader.getPos() !== resume) {
      await reader.seek(resume)
    }
  }
}
