import type { RemoteEntityChange } from '../../../shared/types'
import { createEntitySubscriptions } from '../domain/entitySubscriptions'

const subscriptions = createEntitySubscriptions()
const channel = 'yishankanban:entities-changed'
let count = 0
function receive(event: Event) {
  const { detail, localMutation } = event as CustomEvent<RemoteEntityChange[]> & { localMutation?: boolean }
  subscriptions.publish(detail ?? [], localMutation === true)
}

export const subscribeEntities: typeof subscriptions.subscribe = (kinds, listener, ids) => {
  if (count++ === 0) window.addEventListener(channel, receive)
  const stop = subscriptions.subscribe(kinds, listener, ids)
  let active = true
  return () => {
    if (!active) return
    active = false
    stop()
    if (--count === 0) window.removeEventListener(channel, receive)
  }
}
