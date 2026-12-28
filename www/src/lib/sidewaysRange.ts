/**
 * By touch, a range input moves only for a sideways drag: a swipe up or down that starts on it scrolls the page, and leaves
 * it where it was. Left to itself, a browser moves a range input to where a finger lands, before it knows the finger is
 * scrolling. Nothing here is specific to this site.
 *
 * On a touch screen (`pointer: coarse`), the input stops taking pointer events itself (the keyboard still moves it), and its
 * parent takes them instead, with `touch-action: pan-y`: the browser keeps swipes up and down for scrolling, and hands over
 * sideways ones. Each move sets the input's value as a person would, so its `input` and `change` listeners (React's
 * `onChange`) fire as usual.
 */
import { useEffect } from 'react'

const { abs, max, min, round } = Math

/** A touch moved this far, CSS px, says which way it's going */
const SLOP = 8

/** A touch that's moved `dx`, `dy` CSS px from where it started: a sideways drag, a scroll, or too soon to say */
export function gesture(dx: number, dy: number, slop = SLOP): 'drag' | 'scroll' | null {
  if (max(abs(dx), abs(dy)) < slop) return null
  return abs(dx) > abs(dy) ? 'drag' : 'scroll'
}

/**
 * The value under `x` (client px), on a range input spanning `left` to `left + width`, whose thumb is `thumb` px wide: the
 * thumb's center runs from `thumb / 2` in from one end to as far in from the other.
 */
export function valueAt(
  x: number,
  { left, width }: { left: number, width: number },
  { min: lo, max: hi, step }: { min: number, max: number, step: number },
  thumb: number,
): number {
  const frac = min(1, max(0, (x - left - thumb / 2) / (width - thumb)))
  return min(hi, lo + round(frac * (hi - lo) / step) * step)
}

/**
 * Makes `input` move only for a sideways drag, by touch
 * @param thumb Its thumb's width, CSS px; 0 for an input drawn some other way, over its whole width
 * @returns A function that undoes this
 */
export function sidewaysRange(input: HTMLInputElement, { thumb = 16 }: { thumb?: number } = {}): () => void {
  const parent = input.parentElement
  if (!parent) return () => {}
  // The value setter under React's own, so React sees the change as a person's
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  const coarse = matchMedia('(pointer: coarse)')
  const apply = () => {
    input.style.pointerEvents = coarse.matches ? 'none' : ''
    parent.style.touchAction = coarse.matches ? 'pan-y' : ''
  }
  apply()
  coarse.addEventListener('change', apply)

  const move = (x: number) => {
    const v = `${valueAt(x, input.getBoundingClientRect(), { min: Number(input.min), max: Number(input.max), step: Number(input.step) || 1 }, thumb)}`
    if (v === input.value || !setValue) return
    setValue.call(input, v)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  let down: { id: number, x: number, y: number, dragging: boolean } | null = null
  const drag = (e: PointerEvent) => {
    if (!down) return
    down.dragging = true
    parent.setPointerCapture(e.pointerId)
    move(e.clientX)
  }
  const onDown = (e: PointerEvent) => {
    // The input took it itself (a mouse, on a screen where that's fine), or it can't move
    if (e.target === input || !e.isPrimary || input.disabled) return
    // Beside the input, e.g. on a label next to it
    const r = input.getBoundingClientRect()
    if (e.clientX < r.left - thumb / 2 || e.clientX > r.right + thumb / 2) return
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, dragging: false }
    if (e.pointerType === 'mouse') drag(e)
  }
  const onMove = (e: PointerEvent) => {
    if (!down || e.pointerId !== down.id) return
    if (down.dragging) return move(e.clientX)
    const g = gesture(e.clientX - down.x, e.clientY - down.y)
    if (g === 'scroll') down = null
    else if (g === 'drag') drag(e)
  }
  const onUp = (e: PointerEvent) => {
    if (!down || e.pointerId !== down.id) return
    if (down.dragging) input.dispatchEvent(new Event('change', { bubbles: true }))
    down = null
  }
  parent.addEventListener('pointerdown', onDown)
  parent.addEventListener('pointermove', onMove)
  parent.addEventListener('pointerup', onUp)
  // A scroll: the browser took the touch over
  parent.addEventListener('pointercancel', onUp)
  return () => {
    coarse.removeEventListener('change', apply)
    parent.removeEventListener('pointerdown', onDown)
    parent.removeEventListener('pointermove', onMove)
    parent.removeEventListener('pointerup', onUp)
    parent.removeEventListener('pointercancel', onUp)
    input.style.pointerEvents = ''
    parent.style.touchAction = ''
  }
}

/** `sidewaysRange`, for a React-rendered input (pass it from a ref callback's state) */
export function useSidewaysRange(input: HTMLInputElement | null, thumb?: number) {
  useEffect(() => input ? sidewaysRange(input, { thumb }) : undefined, [input, thumb])
}
