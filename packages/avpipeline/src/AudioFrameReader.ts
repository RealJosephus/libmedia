/** Owns shared decoder frames until the renderer consumes them or changes position. */
export default class AudioFrameReader<T extends number | bigint> {
  private frames: T[] = []
  private pending: Promise<void> | undefined
  private generation = 0
  private closed = false
  private readonly pull: (clocked: boolean) => Promise<T | T[]>
  private readonly cancel: () => Promise<unknown>
  private readonly release: (frame: T) => void
  private readonly interrupted: T

  constructor(
    pull: (clocked: boolean) => Promise<T | T[]>, cancel: () => Promise<unknown>,
    release: (frame: T) => void, interrupted: T
  ) {
    this.pull = pull
    this.cancel = cancel
    this.release = release
    this.interrupted = interrupted
  }

  async read(clocked: boolean): Promise<T> {
    const generation = this.generation
    while (!this.closed && generation === this.generation) {
      if (this.frames.length) {
        return this.frames.shift()!
      }
      if (!this.pending) {
        this.pending = this.pull(clocked).then((result) => {
          const frames = Array.isArray(result) ? result : [result]
          if (generation === this.generation) {
            this.frames = frames
          }
          else {
            this.discard(frames)
          }
        }).finally(() => {
          this.pending = undefined
        })
      }
      await this.pending
    }
    return this.interrupted
  }

  private discard(frames: T[]) {
    for (const frame of frames) {
      if (frame > 0) {
        this.release(frame)
      }
    }
  }

  async reset(close = false) {
    this.generation++
    if (close) {
      this.closed = true
    }
    this.discard(this.frames)
    this.frames = []
    const pending = this.pending
    if (pending) {
      await Promise.all([this.cancel(), pending])
    }
  }
}
