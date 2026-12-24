import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AssembleContextLike } from '../../src/progress-updates.ts'
import { ORDER, SECTION, TEXT, installWindowsShellNote, shellNote } from '../../src/windows-shell-note.ts'

const presets = { composedPreset: (ctx: unknown) => (ctx as { preset?: string }).preset }
const agent = (preset?: string) => ({ agent: { ctx: { preset } } })

test('every agent with a design shell gets the note; chat, unknown agents and a failing registry do not', () => {
  for (const preset of ['os-optics-lead', 'os-optics-staff', 'standard', 'my-own-preset']) assert.equal(shellNote(agent(preset), presets), TEXT, preset)
  for (const context of [agent('chat'), agent(), {}, undefined]) assert.equal(shellNote(context, presets), '')
  assert.equal(shellNote(agent('standard'), undefined), '')
  assert.equal(shellNote(agent('standard'), { composedPreset: () => { throw new Error('gone') } }), '')
})

test('the section exists on Windows only', () => {
  const sections: { name: string; order: number; text: (context: AssembleContextLike) => string }[] = []
  const ctx = { inject: (_names: string[], callback: (child: any) => void) => callback({ agentPresets: presets,
    systemPrompt: { section: (section: (typeof sections)[number]) => { sections.push(section); return () => {} } } }) }
  for (const platform of ['linux', 'darwin'] as const) installWindowsShellNote(ctx, platform)
  assert.equal(sections.length, 0)
  installWindowsShellNote(ctx, 'win32')
  assert.deepEqual(sections.map(({ name, order }) => ({ name, order })), [{ name: SECTION, order: ORDER }])
  assert.equal(sections[0]!.text(agent('os-optics-lead')), TEXT)
})
