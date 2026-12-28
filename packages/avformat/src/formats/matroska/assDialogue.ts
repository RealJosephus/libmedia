/** Matroska stores the event timestamps in the block and its duration, outside the UTF-8 payload. */
export function assTimestamp(milliseconds: bigint) {
  const ticks = milliseconds < 0n ? 0n : (milliseconds + 5n) / 10n
  const pair = (value: bigint) => value.toString().padStart(2, '0')
  return `${ticks / 360000n}:${pair(ticks / 6000n % 60n)}:${pair(ticks / 100n % 60n)}.${pair(ticks % 100n)}`
}

export function matroskaAssHeader(source: string, codec: string) {
  const version = /^\s*ScriptType\s*:\s*v4\.00(\+?)\s*$/im.exec(source)
  const ssa = version ? !version[1] : /\[V4 Styles\]/i.test(source) || /(?:\/|_)SSA$/i.test(codec)
  const format = 'Format: ' + (ssa ? 'Marked' : 'Layer') + ', Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  const lines = source ? source.split(/\r\n|\n|\r/) : ['[Script Info]', 'ScriptType: v4.00' + (ssa ? '' : '+')]
  const events = lines.findIndex((line) => line.trim().toLowerCase() === '[events]')
  if (events === -1) {
    lines.push('[Events]', format)
  }
  else {
    let at = events + 1
    while (at < lines.length && !/^\s*(?:\[|Format\s*:)/i.test(lines[at])) {
      at++
    }
    if (at < lines.length && /^\s*Format\s*:/i.test(lines[at])) {
      lines[at] = format
    }
    else {
      lines.splice(events + 1, 0, format)
    }
  }
  return { ssa, header: lines.join('\n') }
}

export function matroskaAssDialogue(packet: string, startMs: bigint, endMs: bigint, ssa: boolean) {
  const orderEnd = packet.indexOf(',')
  const layerEnd = packet.indexOf(',', orderEnd + 1)
  if (orderEnd === -1 || layerEnd === -1) {
    return ''
  }
  const layer = ssa ? 'Marked=0' : packet.slice(orderEnd + 1, layerEnd).trim() || '0'
  // Everything following the layer is already in ASS field order. The Text field can contain arbitrary commas and spaces.
  return `Dialogue: ${layer},${assTimestamp(startMs)},${assTimestamp(endMs)},${packet.slice(layerEnd + 1)}`
}
