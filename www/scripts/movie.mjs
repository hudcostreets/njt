#!/usr/bin/env node
/**
 * Record `/replay` as an MP4, frame by frame, so it's smooth however slow the drawing is.
 * Needs Chrome, ffmpeg and a running site (`pnpm dev` and `pnpm dev:worker`).
 *
 *   node scripts/movie.mjs -f 261219T1600 -t 261219T1900 -s 30 [-q 'll=40.73-74.06+13&r=87'] tmp/rush.mp4
 *
 * Given a directory instead, it writes each frame there as a PNG (`0000.png`, …), without ffmpeg: to compare two
 * builds' frames byte for byte.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'

const { values, positionals: [output] } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string', short: 'f' },
    to: { type: 'string', short: 't' },
    seconds: { type: 'string', short: 's', default: '30' },
    query: { type: 'string', short: 'q', default: '' },
    fps: { type: 'string', short: 'r', default: '30' },
    width: { type: 'string', short: 'w', default: '1080' },
    height: { type: 'string', short: 'h', default: '1080' },
    base: { type: 'string', short: 'b', default: 'http://localhost:8466' },
  },
})
if (!output || !values.from || !values.to) throw new Error('Usage: movie.mjs -f YYMMDDTHHMM -t YYMMDDTHHMM [-s SECONDS] [-q QUERY] OUTPUT.mp4|FRAMES_DIR')
const video = output.endsWith('.mp4')
const [seconds, fps, width, height] = [values.seconds, values.fps, values.width, values.height].map(Number)
/** Eastern time, as in the page's `t=`: only the length matters here, so a clock change in between isn't allowed for */
const wall = s => Date.parse(s.replace(/^(\d\d)(\d\d)(\d\d)T(\d\d)(\d\d)$/, '20$1-$2-$3T$4:$5:00Z')) / 1000
const length = wall(values.to) - wall(values.from)
if (!(length > 0)) throw new Error('`--to` must be after `--from`')
const frames = Math.round(seconds * fps)

const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--enable-gpu'] })
try {
  // Drawn at 1.5x: text and lines come out larger, as suits a video seen small
  const scale = 1.5
  const page = await browser.newPage({ viewport: { width: Math.round(width / scale), height: Math.round(height / scale) }, deviceScaleFactor: scale })
  page.on('pageerror', e => console.error(`${e}`))
  await page.goto(`${values.base}/replay?mv&t=${values.from}${values.query && `&${values.query}`}`)
  await page.waitForFunction(() => window.__replay)
  const start = await page.evaluate(() => window.__replay.start)

  // One frame per call, after the page says it's drawn
  async function* shots(type) {
    for (let i = 0; i < frames; i++) {
      await page.evaluate(t => window.__replay.seek(t), start + i / frames * length)
      yield [i, await page.screenshot(type === 'png' ? { type } : { type, quality: 95 })]
      if (i % 100 === 0) console.error(`${i} / ${frames}`)
    }
  }
  if (video) {
    await mkdir(dirname(output), { recursive: true })
    const ffmpeg = spawn('ffmpeg', [
      '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', `${fps}`, '-i', '-',
      '-c:v', 'libx264', '-crf', '20', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output,
    ], { stdio: ['pipe', 'inherit', 'inherit'] })
    const done = once(ffmpeg, 'close')
    for await (const [, jpeg] of shots('jpeg')) if (!ffmpeg.stdin.write(jpeg)) await once(ffmpeg.stdin, 'drain')
    ffmpeg.stdin.end()
    const [code] = await done
    if (code) throw new Error(`ffmpeg exited with ${code}`)
  } else {
    await mkdir(output, { recursive: true })
    for await (const [i, png] of shots('png')) await writeFile(`${output}/${String(i).padStart(4, '0')}.png`, png)
  }
  console.log(output)
} finally {
  await browser.close()
}
