// A stand-in Kit in a workspace (test/support/workspace-kit.ts): prints the binding it was given, the folder it ran in
// and its arguments (`KITCALL|...`). A write (anything but the Kit's read commands) also records them in `kit-calls.log`
// beside the command, and fails when it cannot.
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

const [folder, ...argv] = process.argv.slice(2)
const args = argv.join(' ')
const line = [process.env.DSH_OSO_DESIGN_ID, process.env.DSH_OSO_DESIGN_VARIANT, process.env.DSH_OSO_DESIGN_WORKSPACE, process.cwd(), args]
  .map(value => value ?? '').join('|')
console.log(`KITCALL|${line}`)
if (!/^(?:node (?:status|log|show)|requirement list)/.test(args)) appendFileSync(join(folder, 'kit-calls.log'), line + '\n')
console.log('{"status":"COMPLETED"}')
