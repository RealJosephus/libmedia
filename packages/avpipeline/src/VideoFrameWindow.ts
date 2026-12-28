/** Accounts for frames held by the renderer as well as work submitted to WebCodecs. */
export class VideoFrameWindow {
  held = 0
  private submitted = 0
  private listeners = new Set<() => void>()

  canSubmit(cached: number) {
    return this.held + this.submitted + cached < 3
  }
  submit() {
    this.submitted++
  }
  receive() {
    this.submitted = Math.max(0, this.submitted - 1); this.wake()
  }
  reset() {
    this.submitted = 0; this.wake()
  }

  private wake() {
    for (const listener of this.listeners) {
      listener()
    }
  }

  wait(): Promise<boolean> {
    return new Promise((resolve) => {
      const progress = () => {
        clearTimeout(timer); this.listeners.delete(progress); resolve(true)
      }
      const timer = setTimeout(() => {
        this.listeners.delete(progress); resolve(false)
      }, 1500)
      this.listeners.add(progress)
    })
  }
}
