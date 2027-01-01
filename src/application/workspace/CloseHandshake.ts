/** A cancelled/older renderer acknowledgement must never close a newer session. */
export class CloseHandshake {
  requestId = 0
  pending = false
  approved = false

  begin(): number {
    this.pending = true
    return ++this.requestId
  }

  cancel(): void {
    this.pending = false
    ++this.requestId
  }

  complete(requestId: number): boolean {
    if (!this.pending || requestId !== this.requestId) return false
    this.pending = false
    this.approved = true
    return true
  }
}
