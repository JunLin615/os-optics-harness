/** Which commands of the Kit and the Engine change a design. The parsers of both programs were read, and each command run, for these tables. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readOnlyCommand } from '../../src/design-binding.ts'

test('commands that write design files are writes, whether by themselves or through an option', () => {
  for (const command of [
    'os-optics-kit node commit project.json -m first', 'cd ws && os-optics-kit optimize spec.json', 'os-optics-kit team init --text "50 mm"',
    'os-optics-kit live run p.json --version 2', 'python -m os_optics_kit sweep s.json', 'os-optics-kit dfx check p.json', 'os-optics-kit dfx profile export --out d',
    'os-optics-kit dfx profile import d --out p.json', 'os-optics-kit node reproduce abcdef12 --keep out', 'os-optics-kit cases verify x --out runs',
    'os-optics-kit compare a b --out c', 'os-optics-kit compare a b --commit-holdout h.json', 'os-optics-kit candidates --out=c.csv', 'os-optics-kit candidates --ou c.csv',
    'os-optics-kit team review history R1', 'os-optics-kit jobs status st', 'os-optics-kit new-command',
    'os-optics project run p.json', 'python -m os_optics project evaluate p.json', 'os-optics project update p.json --ops o.json', 'os-optics workspace run w.json',
    'os-optics native build lens.singlet --into P.json', 'os-optics native build lens.singlet -o c.json', 'os-optics native build lens.singlet -oc.json',
    'os-optics export paths run --out e.csv', 'os-optics view run --write-html v.html', 'os-optics view run --snapshot shots', 'os-optics assembly validate a.zip --out v.json',
    'os-optics layout draw l.json --out d', 'os-optics results radiometry run --out r.json', 'os-optics results field run --field-out f.npz', 'os-optics new-command',
    'os-optics assembly plan edit plan --op x', 'os-optics order quote BOM.json', 'python scripts/outcome.py write --status DELIVERED --summary "no help needed"',
    // Quoted text asks for no help.
    'os-optics-kit node commit p.json -m "explain the help text"', 'os-optics-kit node commit p.json -m "see --help"', 'os-optics-kit optimize help --out o',
    'os-optics-kit jobs run st -- python solve.py --help',
  ]) assert.equal(readOnlyCommand(command), false, command)
  for (const launcher of ['os-optics.cmd', '& "C:\\OS Optics\\bin\\os-optics.ps1"', '& "C:/OS Optics/bin/os-optics.exe"']) {
    assert.equal(readOnlyCommand(`${launcher} project run p.json`, { pwsh: true }), false, launcher)
  }
})

test('lookups of the Kit and the Engine and requests for help are reads', () => {
  for (const command of [
    'os-optics-kit', 'os-optics-kit help', 'os-optics-kit -V', 'os-optics-kit skills show', 'os-optics-kit mode set user-directed', 'os-optics-kit summary runs/a', 'os-optics-kit compare a b',
    'os-optics-kit cases vocabulary', 'os-optics-kit modulator profiles', 'os-optics-kit present list d', 'os-optics-kit present settings', 'os-optics-kit study status st',
    'os-optics-kit study budget st', 'os-optics-kit team review audit R1', 'os-optics-kit team ledger list', 'os-optics-kit dfx rules show x', 'os-optics-kit live case list',
    'os-optics-kit candidates --category LENS', 'os-optics-kit optimize --help', 'os-optics-kit node commit -h',
    'os-optics --version', 'os-optics doctor', 'os-optics catalog status', 'os-optics results monitors runs/a', 'os-optics native describe lens.singlet', 'os-optics project run --help',
    'os-optics assembly plan show plan', 'os-optics assembly plan history plan', 'os-optics assembly verify a.zip', 'os-optics project verify run', 'os-optics project get p.json components',
    'os-optics project example', 'python scripts/outcome.py check', 'python scripts/outcome.py write --help',
  ]) assert.equal(readOnlyCommand(command), true, command)
  assert.equal(readOnlyCommand('os-optics-kit.cmd node log', { pwsh: true }), true)
})
