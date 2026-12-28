/** The macOS runner has no /proc. Keep ps output local and record only the app's processes.
 * ps prints one command string, not argv. Keep it intact for paths with spaces and split only to find flags. */
export function macProcesses(output) {
  return output.trimEnd().split('\n').map(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!match) throw new Error('unexpected ps process row')
    const [, pid, ppid, command] = match
    return { pid: Number(pid), ppid: Number(ppid), command, cmdline: command.split(/\s+/) }
  })
}

// lsof -nP -F pfPn: PID, protocol, numeric local endpoint and (for connected sockets) peer.
// Reject unknown formats instead of silently omitting connections from the loopback check.
export function macSockets(output) {
  let pid
  let file
  const rows = []
  const address = endpoint => {
    const match = /^(\[[^\]]+\]|[^:]+):(\d+|\*)$/.exec(endpoint)
    if (!match) throw new Error('unexpected lsof endpoint')
    return match[1]
  }
  for (const line of output.trimEnd().split('\n')) {
    if (/^p\d+$/.test(line)) {
      pid = Number(line.slice(1))
      file = undefined
    } else if (/^f\d+/.test(line)) {
      file = undefined
    } else if (/^P(TCP|UDP)$/.test(line)) {
      file = line.slice(1).toLowerCase()
    } else if (line.startsWith('n') && pid && file) {
      const endpoints = line.slice(1).split('->').map(address)
      if (endpoints.length > 2) throw new Error('unexpected lsof peer')
      const [local, remote = ''] = endpoints
      rows.push({ pid, file, local, remote, plain: true })
    } else throw new Error('unexpected lsof socket row')
  }
  return rows
}
