/** A final WebVTT cue can end at EOF without a separating blank line. */
export default async function readBlock(readLine: () => Promise<string>, atEnd: () => boolean, onHeader?: () => void) {
  const lines: string[] = []
  for (;;) {
    let line: string
    try {
      line = await readLine()
    }
    catch (error) {
      if (lines.length && atEnd()) {
        break
      }
      throw error
    }
    if (!line) {
      break
    }
    if (/^\uFEFF?WEBVTT(?:[ \t]|$)/.test(line) && (!lines.length || onHeader)) {
      onHeader?.()
      break
    }
    lines.push(line)
  }
  return lines.join('\n').trim()
}
