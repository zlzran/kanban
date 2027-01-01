import type { KernelChangeEvent, KernelWorkspaceBatch } from './contracts'

// A desktop batch already publishes its creates as one IPC notification.
// Keep the stream as the recovery path if the acknowledgement is lost.
export class CreationEchoes {
  private readonly commands = new Map<string, { keys: Set<string>; early?: KernelChangeEvent[] }>()
  begin(commandId: string, batch: KernelWorkspaceBatch) {
    const keys = new Set<string>()
    for (const item of batch.boardCreates ?? []) keys.add('kanban:' + item.id)
    for (const item of batch.projectCreates ?? []) keys.add('project:' + item.id)
    for (const item of batch.tagCreates ?? []) keys.add('tag:' + item.id)
    for (const item of batch.cards.creates ?? []) keys.add('card:' + item.id)
    if (!keys.size) return
    // Eviction can only cause an extra refresh, never suppress a later mutation.
    if (this.commands.size >= 128) this.commands.delete(this.commands.keys().next().value!)
    this.commands.set(commandId, { keys, early: [] })
  }
  consume(event: KernelChangeEvent) {
    if (!event.commandId || event.operation !== 'created') return false
    const command = this.commands.get(event.commandId)
    if (!command?.keys.delete(event.entityType + ':' + event.entityId)) return false
    if (command.early) command.early.push(event)
    else if (!command.keys.size) this.commands.delete(event.commandId)
    return true
  }
  finish(id: string, acknowledged: boolean) {
    const command = this.commands.get(id)
    if (!command) return []
    const early = command.early ?? []
    command.early = undefined
    if (!acknowledged || !command.keys.size) this.commands.delete(id)
    return acknowledged ? [] : early
  }
  clear() { this.commands.clear() }
}
