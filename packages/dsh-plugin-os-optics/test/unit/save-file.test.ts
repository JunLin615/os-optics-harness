import { test } from 'node:test'
import assert from 'node:assert/strict'
import { downloadBytes, saveViewerFile, type SaveDocument } from '../../src/client/save-file.ts'

test('C8: a file the Viewer asked to save is saved from this page: a Blob behind an anchor download, then let go', async () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 10])
  const file = { filename: 'Spot diagram.png', mime: 'image/png' as const, data: bytes.toString('base64') }
  assert.deepEqual(Buffer.from(downloadBytes(file)), bytes)
  const events: string[] = []
  const blobs = new Map<string, Blob>()
  let anchor: Record<string, unknown> | undefined
  const doc = {
    createElement: (tag: string) => {
      assert.equal(tag, 'a')
      anchor = { style: {}, click: () => { events.push(`click ${String(anchor!.download)} ${String(anchor!.href)}`) }, remove: () => { events.push('remove') } }
      return anchor
    },
    body: { append: (node: unknown) => { assert.equal(node, anchor); events.push('append') } },
  } as unknown as SaveDocument
  const urls = {
    createObjectURL: (blob: Blob) => { const url = `blob:test/${blobs.size}`; blobs.set(url, blob); return url },
    revokeObjectURL: (url: string) => { events.push(`revoke ${url}`) },
  }
  saveViewerFile(file, doc, urls)
  assert.deepEqual(events, ['append', 'click Spot diagram.png blob:test/0', 'remove'])
  assert.equal(anchor?.rel, 'noopener')
  assert.equal(anchor?.target, undefined, 'no new window')
  const blob = blobs.get('blob:test/0')!
  assert.equal(blob.type, 'image/png')
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), bytes)
})
