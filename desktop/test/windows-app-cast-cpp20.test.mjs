/**
 * The Windows app-cast helper compiles as C++20 (series patch 17). packages/computer-use/app-cast/native/build.mjs
 * compiles windows/Main.cpp, which uses C++/WinRT, with MSVC `cl`. Under /std:c++17 C++/WinRT takes
 * <experimental/coroutine>, and MSVC 14.52 (Visual Studio 18) rejects that header with STL1011, so the Windows x64
 * desktop build stopped with "app-cast: cl failed (2)". The test runs the tree's own build.mjs in place, in a child
 * Node that presents itself as win32, with a recording `cl` stand-in first on PATH and a stand-in frame-forwarding SDK
 * that a resolve hook supplies, so nothing is written into the tree; it checks the compiler command line. Needs
 * OSO_DESKTOP_TREE (no install); POSIX only, since the stand-in `cl` is a script.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { appliedTree, temporaryDirectory, treeSkip } from './support.mjs'

const NATIVE = ['packages', 'computer-use', 'app-cast', 'native']
const SDK_SPECIFIER = '@deepseek-ai/libreoffice-kit/frame-forwarding/sdk'
// The upstream helper command line apart from the language standard (dsh-v0.3.0-rc.2 build.mjs buildWindows).
const COMPILE_FLAGS = ['/nologo', '/std:c++20', '/EHsc', '/MD', '/O2', '/utf-8', '/D_WIN32_WINNT=0x0A00']
const LINK = ['/link', 'windowsapp.lib', 'd3d11.lib', 'd3dcompiler.lib', 'dxgi.lib', 'user32.lib', 'advapi32.lib', 'bcrypt.lib']
/** The SDK's sources, which the pinned build compiles into the ARM64 helper instead of linking the prebuild. */
const SDK_SOURCES = ['src/frame_forwarding.cpp', 'src/frame_forwarding_win.cpp']

/** Write the stand-ins: a frame-forwarding SDK, the preload that presents win32 and supplies it, and `cl`. */
function standIns(directory) {
  const sdk = join(directory, 'sdk')
  mkdirSync(join(sdk, 'include'), { recursive: true })
  writeFileSync(join(sdk, 'LICENSE'), 'stand-in SDK licence\n')
  writeFileSync(join(sdk, 'include', 'dsh_frame_forwarding.h'), '')
  for (const arch of ['x64', 'arm64']) {
    mkdirSync(join(sdk, 'prebuilds', `win32-${arch}`), { recursive: true })
    writeFileSync(join(sdk, 'prebuilds', `win32-${arch}`, 'dsh_frame_forwarding_sdk.lib'), '')
  }
  // The shape of @deepseek-ai/libreoffice-kit 0.2.5 frame-forwarding/sdk.json, the file its `./frame-forwarding/sdk`
  // export names.
  writeFileSync(join(sdk, 'sdk.json'), JSON.stringify({
    version: '0.0.0-stand-in', header: 'include/dsh_frame_forwarding.h', sources: SDK_SOURCES,
    staticLibraries: Object.fromEntries(['x64', 'arm64'].map(arch =>
      [`win32-${arch}`, `prebuilds/win32-${arch}/dsh_frame_forwarding_sdk.lib`])),
  }))
  const preload = join(directory, 'win32.mjs')
  writeFileSync(preload, [
    "import { registerHooks } from 'node:module'",
    `const sdk = ${JSON.stringify(pathToFileURL(join(sdk, 'sdk.json')).href)}`,
    'registerHooks({ resolve(specifier, context, next) {',
    `  return specifier === ${JSON.stringify(SDK_SPECIFIER)} ? { url: sdk, shortCircuit: true } : next(specifier, context)`,
    '} })',
    "Object.defineProperty(process, 'platform', { value: 'win32' })",
    '',
  ].join('\n'))
  const bin = join(directory, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'cl'), [
    '#!/usr/bin/env node',
    "const { appendFileSync, writeFileSync } = require('node:fs')",
    'const args = process.argv.slice(2)',
    "appendFileSync(process.env.OSO_TEST_CL_LOG, JSON.stringify(args) + '\\n')",
    "const output = args.find(arg => arg.startsWith('/Fe'))",
    "if (output) writeFileSync(output.slice(3), 'stand-in helper')",
    '',
  ].join('\n'))
  chmodSync(join(bin, 'cl'), 0o755)
  return { sdk, preload, bin }
}

test('the tree builds the Windows app-cast helper as C++20, with upstream\'s other flags and libraries', {
  skip: treeSkip || (process.platform === 'win32' && 'the stand-in cl is a POSIX script'),
}, (t) => {
  const native = join(appliedTree, ...NATIVE)
  const script = join(native, 'build.mjs')
  assert.ok(existsSync(script), script)
  const directory = temporaryDirectory(t, 'oso-desktop-app-cast-')
  const { sdk, preload, bin } = standIns(directory)
  const before = readdirSync(native, { recursive: true }).sort()
  for (const arch of ['x64', 'arm64']) {
    const output = join(directory, 'out', arch)
    const log = join(directory, `cl-${arch}.jsonl`)
    const temp = join(directory, 'tmp')
    mkdirSync(temp, { recursive: true })
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, script, '--arch', arch,
      '--output-directory', output], {
      cwd: directory, encoding: 'utf8',
      env: { ...process.env, PATH: bin + delimiter + process.env.PATH, VSCMD_ARG_TGT_ARCH: arch, OSO_TEST_CL_LOG: log,
        TMPDIR: temp, TEMP: temp, TMP: temp },
    })
    assert.equal(result.status, 0, `${arch}: ${result.stdout}${result.stderr}`)
    assert.match(result.stdout, /app-cast: built .*dsh-app-cast-helper\.exe/, arch)
    const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(calls.length, 1, `${arch}: one cl run`)
    const args = calls[0]
    assert.ok(args.includes('/std:c++20'), `${arch}: ${args.join(' ')}`)
    assert.ok(!args.includes('/std:c++17'), `${arch}: ${args.join(' ')}`)
    assert.deepEqual(args.filter(arg => /^[/-]await/i.test(arg) || /_SILENCE_|_HAS_/.test(arg)), [], arch)
    assert.deepEqual(args.slice(0, COMPILE_FLAGS.length), COMPILE_FLAGS, arch)
    // Since 0.4.0 cl runs in a scratch folder under the temporary directory (its object files land there, never in the
    // output folder that packaging copies whole), and the ARM64 helper compiles the SDK's sources (observed on
    // @deepseek-ai/dsh 0.4.0-rc.2).
    const inputs = arch === 'arm64' ? SDK_SOURCES.map(file => join(sdk, file)) : [join(sdk, 'prebuilds', `win32-${arch}`, 'dsh_frame_forwarding_sdk.lib')]
    const rest = args.slice(COMPILE_FLAGS.length)
    const [include, source, executable] = rest
    assert.equal(include, '/I' + join(sdk, 'include'), arch)
    assert.equal(source, join(native, 'windows', 'Main.cpp'), arch)
    assert.equal(executable, '/Fe' + join(output, 'dsh-app-cast-helper.exe'), arch)
    assert.deepEqual(rest.slice(3, 3 + inputs.length), inputs, arch)
    assert.deepEqual(rest.slice(3 + inputs.length), LINK, arch)
    assert.deepEqual(args.filter(arg => arg.startsWith('/Fo')), [], `${arch}: no object path in the output folder`)
    assert.deepEqual(readdirSync(temp).filter(name => name.startsWith('dsh-app-cast-')), [], `${arch}: the scratch folder is removed`)
    assert.equal(JSON.parse(readFileSync(join(output, 'dsh-app-cast-helper.json'), 'utf8')).platform, `win32-${arch}`, arch)
  }
  assert.deepEqual(readdirSync(native, { recursive: true }).sort(), before, 'nothing written into the tree')
})
