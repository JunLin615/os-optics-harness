import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { macProcesses, macSockets, appSockets } from '../smoke/macos.mjs'

test('macOS smoke retains the bundle path with spaces and finds launcher flags', () => {
  const launcher = '/Users/runner/Applications/OS Optics.app/Contents/Resources/payload/oso_launcher.py'
  const [row] = macProcesses('  456   123 python3 -I -B ' + launcher + ' --desktop-supervisor\n')
  assert.equal(row.pid, 456)
  assert.equal(row.ppid, 123)
  assert.ok(row.command.includes(launcher))
  assert.ok(row.cmdline.includes('-B'))
  assert.ok(row.cmdline.includes('--desktop-supervisor'))
  assert.throws(() => macProcesses('bad row'))
})

test('macOS smoke keeps listeners, IPv6, UDP and outside peers for the loopback verdict', () => {
  const output = [
    'p123', 'f7', 'PTCP', 'n127.0.0.1:9222',
    'f8', 'PTCP', 'n[::1]:9999->[::1]:56789',
    'p456', 'f10', 'PUDP', 'n*:1234->192.0.2.5:53', '',
  ].join('\n')
  assert.deepEqual(macSockets(output), [
    { pid: 123, file: 'tcp', local: '127.0.0.1', remote: '', plain: true },
    { pid: 123, file: 'tcp', local: '[::1]', remote: '[::1]', plain: true },
    { pid: 456, file: 'udp', local: '*', remote: '192.0.2.5', plain: true },
  ])
  assert.throws(() => macSockets('p123\nf3\nPTCP\nn127.0.0.1:80->malformed\n'))
  assert.throws(() => macSockets('n127.0.0.1:80\n'))
})

const lsof = process.platform === 'darwin' ? '/usr/sbin/lsof' : '/usr/bin/lsof'
test('lsof reports a TCP-only app without requiring any UDP sockets', { skip: !existsSync(lsof) }, async t => {
  const server = createServer()
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const rows = appSockets(new Set([process.pid]), lsof)
  assert.ok(rows.some(row => row.pid === process.pid && row.file === 'tcp' && row.local === '127.0.0.1'))
})
