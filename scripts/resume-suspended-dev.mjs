import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

// Ctrl-Z stops the whole terminal job, including Electron's single-instance
// listener. Only resume the same user's matching development job on this tty.
export function suspendedDevGroups(output, root, self, uid) {
  const rows = output.split('\n').flatMap(line => {
    const fields = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/)
    if (!fields) return []
    const [, pid, group, owner, tty, state, command] = fields
    return [{ pid: Number(pid), group: Number(group), owner: Number(owner), tty, state, command }]
  })
  const current = rows.find(row => row.pid === self)
  if (!current || !current.tty.startsWith('ttys')) return []
  const vite = join(root, 'node_modules/.bin/electron-vite')
  return [...new Set(rows.filter(row => row.owner === uid && row.tty === current.tty &&
    row.group > 1 && row.group !== current.group && row.state.startsWith('T') &&
    row.command === 'node ' + vite + ' dev' &&
    rows.some(parent => parent.pid === row.group && parent.owner === uid &&
      parent.tty === current.tty && parent.state.startsWith('T') && parent.command === 'npm run dev')
  ).map(row => row.group))]
}

export function resumeSuspendedDev(root) {
  if (!process.stdin.isTTY) return
  try {
    const output = execFileSync('/bin/ps', ['-ww', '-o', 'pid,pgid,uid,tty,stat,command'], { encoding: 'utf8' })
    for (const group of suspendedDevGroups(output, root, process.pid, process.getuid())) {
      process.kill(-group, 'SIGCONT')
      console.info('Resumed a suspended development session. Quit the app normally before restarting.')
    }
  } catch {
    console.warn('Could not check for suspended development sessions. Check terminal jobs if no window appears.')
  }
}
