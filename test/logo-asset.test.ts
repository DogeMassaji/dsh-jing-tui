import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { inflateSync } from 'node:zlib'
import { LOGO_HEIGHT, LOGO_WIDTH, renderJingLogo } from '../src/ui/logo.js'
import { createTheme } from '../src/ui/theme.js'

/**
 * `docs/assets/Jing-logo.png` is the design source: `src/ui/logo.ts` restates
 * it as ASCII. This test decodes the tracked PNG and folds it exactly like the
 * renderer, so a redrawn logo that only lands in one of the two files fails
 * instead of silently drifting.
 */
const SOURCE = new URL('../docs/assets/Jing-logo.png', import.meta.url)

type Grid = readonly (readonly string[])[]

/** Decode an 8-bit, non-interlaced RGBA PNG into one colour letter per pixel. */
function decodePng(bytes: Buffer): Grid {
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'not a PNG')
  let width = 0
  let height = 0
  const idat: Buffer[] = []
  for (let pos = 8; pos < bytes.length; ) {
    const length = bytes.readUInt32BE(pos)
    const type = bytes.toString('ascii', pos + 4, pos + 8)
    const body = bytes.subarray(pos + 8, pos + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      assert.equal(body[8], 8, 'only 8-bit depth is supported')
      assert.equal(body[9], 6, 'only RGBA colour type is supported')
      assert.equal(body[12], 0, 'interlaced PNG is not supported')
    } else if (type === 'IDAT') {
      idat.push(body)
    }
    pos += length + 12
  }
  assert.ok(width > 0 && height > 0, 'no IHDR chunk')

  const raw = inflateSync(Buffer.concat(idat))
  const bpp = 4
  const stride = width * bpp
  const rows: string[][] = []
  let previous = Buffer.alloc(stride)
  let cursor = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor]
    cursor += 1
    const line = Buffer.from(raw.subarray(cursor, cursor + stride))
    cursor += stride
    unfilter(filter, line, previous, bpp)
    rows.push(Array.from({ length: width }, (_, x) => classify(line, x)))
    previous = line
  }
  return rows
}

function unfilter(filter: number, line: Buffer, previous: Buffer, bpp: number): void {
  for (let i = 0; i < line.length; i += 1) {
    const left = i >= bpp ? line[i - bpp]! : 0
    const above = previous[i]!
    const corner = i >= bpp ? previous[i - bpp]! : 0
    switch (filter) {
      case 0:
        break
      case 1:
        line[i] = (line[i]! + left) & 0xff
        break
      case 2:
        line[i] = (line[i]! + above) & 0xff
        break
      case 3:
        line[i] = (line[i]! + ((left + above) >> 1)) & 0xff
        break
      case 4: {
        const estimate = left + above - corner
        const [pa, pb, pc] = [
          Math.abs(estimate - left),
          Math.abs(estimate - above),
          Math.abs(estimate - corner),
        ]
        const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? above : corner
        line[i] = (line[i]! + predictor) & 0xff
        break
      }
      default:
        assert.fail(`unknown PNG filter ${filter}`)
    }
  }
}

/** Map one pixel to `B` (blue stroke), `Y` (yellow accent) or `.` (no paint). */
function classify(line: Buffer, x: number): string {
  const pixel = line.subarray(x * 4, x * 4 + 4)
  const [red, green, blue, alpha] = [pixel[0]!, pixel[1]!, pixel[2]!, pixel[3]!]
  if (alpha === 0) return '.'
  if (red === 0 && green === 0 && blue === 0) return '.'
  if (blue > red && blue > green && blue >= 96) return 'B'
  if (red >= 96 && green >= 96 && blue <= 96) return 'Y'
  assert.fail(`unexpected source colour rgb(${red}, ${green}, ${blue}) a${alpha}`)
}

/** Crop to the painted bounding box, the region `ART` documents. */
function crop(grid: Grid): string[][] {
  const painted = grid.flatMap((row, y) => row.map((cell, x) => ({ cell, x, y })).filter(({ cell }) => cell !== '.'))
  const [left, right] = [Math.min(...painted.map((p) => p.x)), Math.max(...painted.map((p) => p.x))]
  const [top, bottom] = [Math.min(...painted.map((p) => p.y)), Math.max(...painted.map((p) => p.y))]
  return grid.slice(top, bottom + 1).map((row) => row.slice(left, right + 1))
}

/** Fold two pixel rows into one terminal row, mirroring `compactRow`. */
function fold(art: readonly (readonly string[])[]): string[] {
  const lines: string[] = []
  for (let y = 0; y < art.length; y += 2) {
    let line = ''
    for (let x = 0; x < art[y]!.length; x += 1) {
      const upper = art[y]![x]!
      const lower = art[y + 1]![x]!
      if (upper === lower) line += upper === '.' ? ' ' : '█'
      else if (upper === '.') line += '▄'
      else if (lower === '.') line += '▀'
      else assert.fail(`the source stacks ${upper} over ${lower}`)
    }
    lines.push(line.replace(/\s+$/u, ''))
  }
  return lines
}

test('the tracked source PNG folds to the same compact rows the renderer draws', () => {
  const grid = decodePng(readFileSync(SOURCE))
  assert.equal(grid.length, 16, 'the source stays a 16x16 drawing')
  for (const row of grid) assert.equal(row.length, 16)

  const art = crop(grid)
  assert.equal(art[0]!.length, LOGO_WIDTH, 'bounding box width matches LOGO_WIDTH')
  assert.equal(art.length, LOGO_HEIGHT * 2, 'bounding box height folds into LOGO_HEIGHT rows')

  const plain = renderJingLogo(80, createTheme('256color', false))
  assert.deepEqual(fold(art), plain)
})

test('the tracked source keeps exactly four yellow accent pixels', () => {
  const grid = decodePng(readFileSync(SOURCE))
  const yellow = grid.flatMap((row, y) => row.flatMap((cell, x) => (cell === 'Y' ? [[x, y]] : [])))
  assert.deepEqual(yellow, [
    [6, 7],
    [8, 7],
    [6, 8],
    [8, 8],
  ])
  const blue = grid.flatMap((row) => row.filter((cell) => cell === 'B'))
  assert.equal(blue.length, 25)
})
