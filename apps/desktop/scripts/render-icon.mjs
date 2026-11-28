// Electron main script used by make-icons.mjs: renders an SVG once at 1024px and writes transparent PNGs
// downscaled to each size.  usage: electron scripts/render-icon.mjs <svg> <outDir> <size>...
import { app, BrowserWindow } from 'electron'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const [svgFile, outDir, ...sizes] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const BIG = 1024
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  try {
    const dir = mkdtempSync(join(tmpdir(), 'icon-'))
    // inline SVG (no file:// sub-resource loads)
    const svg = readFileSync(resolve(svgFile), 'utf8').replace('<svg ', `<svg width="${BIG}" height="${BIG}" style="display:block" `)
    writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head><style>html,body{margin:0;background:transparent;overflow:hidden}</style></head><body>${svg}</body></html>`)
    const win = new BrowserWindow({ show: false, width: BIG, height: BIG, frame: false, transparent: true, useContentSize: true, enableLargerThanScreen: true, webPreferences: { offscreen: true } })
    await win.loadFile(join(dir, 'index.html'))
    await new Promise((r) => setTimeout(r, 600))
    const big = await win.webContents.capturePage({ x: 0, y: 0, width: BIG, height: BIG })
    mkdirSync(outDir, { recursive: true })
    for (const s of sizes.map(Number)) writeFileSync(join(outDir, `${s}x${s}.png`), big.resize({ width: s, height: s, quality: 'best' }).toPNG())
    win.destroy()
  } catch (e) {
    console.error(e)
    process.exitCode = 1
  }
  app.quit()
})
