// A chat deleted from the history is held here for a moment so the window can offer Undo. It is
// gone from the list at once; the real delete runs when the hold ends, or at shutdown. A crash
// before then leaves the chat in place, which is the safe way to fail.

export class ChatTrash {
  private readonly held = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(
    private readonly remove: (chatId: string) => Promise<void>,
    private readonly holdMs: number,
    private readonly warn: (message: string) => void = () => {}
  ) {}

  has(chatId: string): boolean {
    return this.held.has(chatId)
  }

  put(chatId: string): void {
    if (this.held.has(chatId)) return
    this.held.set(chatId, setTimeout(() => { void this.finish(chatId) }, this.holdMs))
  }

  /** Take a chat back out; false when it was never held or is already gone. */
  restore(chatId: string): boolean {
    const timer = this.held.get(chatId)
    if (!timer) return false
    clearTimeout(timer)
    this.held.delete(chatId)
    return true
  }

  /** Delete everything still held, now: the host is shutting down. */
  async flush(): Promise<void> {
    await Promise.all([...this.held.keys()].map((chatId) => this.finish(chatId)))
  }

  private async finish(chatId: string): Promise<void> {
    const timer = this.held.get(chatId)
    if (!timer) return
    clearTimeout(timer)
    this.held.delete(chatId)
    try {
      await this.remove(chatId)
    } catch (error) {
      this.warn(`A deleted chat could not be removed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
