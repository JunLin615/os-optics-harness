import { createHash } from 'node:crypto'

/** JSON on one line with sorted keys and no whitespace, readable in any language. */
export function sortedJson(value: unknown): string {
  const sorted = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(sorted)
    if (item === null || typeof item !== 'object') return item
    return Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, v]) => [key, sorted(v)]))
  }
  return JSON.stringify(sorted(value))
}

/** The same in ASCII only and with numbers as Python writes them, which is what digests are taken from. */
export function canonicalJson(value: unknown): string {
  return sortedJson(value).replace(/"(?:[^"\\]+|\\.)*"|-?\d[\d.eE+-]*/g, item => item[0] === '"' ? item : pythonNumber(item))
    .replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
}

/** JavaScript changes to an exponent below 1e-6, Python already below 1e-4 and with at least two digits. */
function pythonNumber(text: string): string {
  const value = Number(text)
  if (value === 0 || Math.abs(value) >= 1e-4) return text
  return value.toExponential().replace(/e-(\d)$/, 'e-0$1')
}

/** A copy of plain data that nobody can change. */
export function frozenCopy<T>(value: T): T {
  const freeze = (item: unknown): void => {
    if (item === null || typeof item !== 'object') return
    Object.values(item).forEach(freeze)
    Object.freeze(item)
  }
  const copy = structuredClone(value)
  freeze(copy)
  return copy
}

export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')
export const canonicalDigest = (value: unknown): string => sha256(canonicalJson(value))
