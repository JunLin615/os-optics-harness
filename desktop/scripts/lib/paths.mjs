/** Locations and single-source records of the OS Optics desktop build. */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const UPSTREAM_SCHEMA = 'os-optics-harness.desktop-upstream'
export const PRODUCT_SCHEMA = 'os-optics-harness.desktop-product'
export const BRAND_SCHEMA = 'os-optics-harness.desktop-brand'
export const BUILD_INFO_SCHEMA = 'os-optics-harness.desktop-build-info'

/** @returns the harness `desktop/` directory. */
export function desktopDirectory() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
}

/** @returns the harness repository root. */
export function harnessRoot(desktop = desktopDirectory()) {
  return resolve(desktop, '..')
}

/** @returns `desktop/patches`. */
export function patchesDirectory(desktop = desktopDirectory()) {
  return join(desktop, 'patches')
}

/** @returns `desktop/brand`. */
export function brandDirectory(desktop = desktopDirectory()) {
  return join(desktop, 'brand')
}

function readSchema(path, schema) {
  const value = JSON.parse(readFileSync(path, 'utf8'))
  if (value === null || typeof value !== 'object' || value.schema !== schema) {
    throw new Error(`${path}: expected schema ${JSON.stringify(schema)}`)
  }
  return value
}

/** @returns desktop/upstream.json, the pinned upstream tag. */
export function readPin(desktop = desktopDirectory()) {
  return readSchema(join(desktop, 'upstream.json'), UPSTREAM_SCHEMA)
}

/** @returns desktop/product.json, the OS Optics desktop identity. */
export function readProduct(desktop = desktopDirectory()) {
  return readSchema(join(desktop, 'product.json'), PRODUCT_SCHEMA)
}

/** @returns desktop/brand/brand.json, the rendered brand file record. */
export function readBrand(desktop = desktopDirectory()) {
  return readSchema(join(brandDirectory(desktop), 'brand.json'), BRAND_SCHEMA)
}

/** @returns the absolute path of the product icon (the workbench plugin icon). */
export function productIconPath(product = readProduct(), desktop = desktopDirectory()) {
  return resolve(desktop, product.icon)
}
