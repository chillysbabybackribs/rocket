// Wake all document waiters as soon as navigation signals readiness. Each wait owns its
// deadline so a stalled page cannot hold a tool forever or leave a polling timer behind.
export class BrowserReadiness {
  private current = true
  private waiters = new Set<() => void>()

  get ready(): boolean { return this.current }

  set ready(value: boolean) {
    this.current = value
    if (value) for (const finish of this.waiters) finish()
  }

  wait(timeout: number): Promise<boolean> {
    if (this.current) return Promise.resolve(true)
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer)
        this.waiters.delete(finish)
        resolve(this.current)
      }
      const timer = setTimeout(finish, timeout)
      this.waiters.add(finish)
    })
  }
}
