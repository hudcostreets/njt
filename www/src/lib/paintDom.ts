/**
 * Paints an element, and what's in it, onto a 2D canvas where the browser laid it out: backgrounds (with their corner
 * radius), canvases, and text. Enough for movie mode's frames (`window.__replay.draw`): the map's and deck's canvases,
 * the clock, the key and the credits. Not borders, shadows, images, transforms or z-index: it paints in document order.
 */
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const { min } = Math

const transparent = (color: string) => color === 'transparent' || /(?:,\s*|\/\s*)0\)$/.test(color)

/** `8px`, or `50%` of the box */
const radius = (css: string, { width, height }: DOMRect) =>
  min(css.endsWith('%') ? min(width, height) * parseFloat(css) / 100 : parseFloat(css) || 0, width / 2, height / 2)

/** `scale`: canvas pixels per CSS pixel. `root`'s top left goes at the canvas's. */
export function paintDom(ctx: Ctx, root: Element, scale: number) {
  const origin = root.getBoundingClientRect()
  const range = root.ownerDocument.createRange()
  ctx.save()
  ctx.scale(scale, scale)
  ctx.translate(-origin.left, -origin.top)

  // Word by word, each where the layout put it, so that wrapping and spacing come out as on screen
  const text = (node: Text, style: CSSStyleDeclaration) => {
    const words = [...node.data.matchAll(/\S+/g)]
    if (!words.length) return
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    if ('letterSpacing' in ctx) ctx.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing
    ctx.fillStyle = style.color
    ctx.textBaseline = 'alphabetic'
    // A text range's box is the font's ascent plus descent, as these are
    const ascent = ctx.measureText(node.data).fontBoundingBoxAscent
    const upper = style.textTransform === 'uppercase'
    for (const { 0: word, index } of words) {
      range.setStart(node, index)
      range.setEnd(node, index + word.length)
      const box = range.getBoundingClientRect()
      if (box.width) ctx.fillText(upper ? word.toUpperCase() : word, box.left, box.top + ascent)
    }
  }

  const paint = (el: Element) => {
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return
    const box = el.getBoundingClientRect()
    if (el instanceof HTMLCanvasElement) {
      if (box.width && box.height) ctx.drawImage(el, box.left, box.top, box.width, box.height)
      return
    }
    if (box.width && box.height && !transparent(style.backgroundColor)) {
      ctx.fillStyle = style.backgroundColor
      ctx.beginPath()
      ctx.roundRect(box.left, box.top, box.width, box.height, radius(style.borderTopLeftRadius, box))
      ctx.fill()
    }
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) text(node as Text, style)
      else if (node.nodeType === Node.ELEMENT_NODE) paint(node as Element)
    }
  }
  paint(root)
  ctx.restore()
}
