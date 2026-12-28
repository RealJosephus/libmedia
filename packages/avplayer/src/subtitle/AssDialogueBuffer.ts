/** A host renderer can copy new ASS packets incrementally and replay the current window after a seek. */
let nextGeneration = 0

export default class AssDialogueBuffer {
  private header = ''
  private generation = 0
  private arrivals = 0
  private cues: { end: bigint, line: string }[] = []

  reset(header = this.header) {
    this.header = header
    this.generation = ++nextGeneration
    this.arrivals = 0
    this.cues.length = 0
  }

  append(line: string, end: bigint, position: bigint) {
    if (++this.arrivals % 64 === 0) {
      const retained = this.cues.filter((cue) => cue.end > position)
      if (retained.length !== this.cues.length) {
        this.cues = retained
        this.generation = ++nextGeneration
      }
    }
    this.cues.push({ end, line })
  }

  read(generation: number, count: number) {
    const reset = generation !== this.generation || count < 0 || count > this.cues.length
    if (!reset && count === this.cues.length) {
      return null
    }
    const lines = this.cues.slice(reset ? 0 : count).map((cue) => cue.line)
    return { generation: this.generation, count: this.cues.length, header: reset ? this.header : undefined,
      dialogues: lines.length ? lines.join('\n') + '\n' : '' }
  }
}
