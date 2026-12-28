/**
 * Keeps use-kbd's `SpeedDial`, fixed in a corner of the screen, from covering controls as they scroll under it: while it
 * overlaps one, `<html>` has `.speed-dial-tucked`, which hides it (in `App.scss`). It's back once they've scrolled clear.
 */
import { useEffect } from 'react'

const { max, min } = Math

const TUCKED = 'speed-dial-tucked'
/** Tuck it this close, CSS px, as well as over */
const MARGIN = 8

const watched = new Set<HTMLElement>()
let frame = 0

type Box = { left: number, right: number, top: number, bottom: number }
const overlap = (a: Box, b: Box) =>
  a.left < b.right + MARGIN && b.left < a.right + MARGIN && a.top < b.bottom + MARGIN && b.top < a.bottom + MARGIN

/** Its button and caret: not the menu they open, upward, which would hide it while in use */
function dial(): Box | null {
  const rects = [...document.querySelectorAll('.kbd-speed-dial-primary, .kbd-speed-dial-chevron')].map(el => el.getBoundingClientRect())
  if (!rects.length) return null
  return {
    left: min(...rects.map(r => r.left)), right: max(...rects.map(r => r.right)),
    top: min(...rects.map(r => r.top)), bottom: max(...rects.map(r => r.bottom)),
  }
}

function check() {
  frame = 0
  const at = dial()
  const covered = !!at && [...watched].some(el => overlap(at, el.getBoundingClientRect()))
  document.documentElement.classList.toggle(TUCKED, covered)
}
const schedule = () => { frame ||= requestAnimationFrame(check) }

/** Hides the `SpeedDial` while it would cover `el` */
export function useClearOfSpeedDial(el: HTMLElement | null) {
  useEffect(() => {
    if (!el) return
    if (!watched.size) {
      window.addEventListener('scroll', schedule, { passive: true })
      window.addEventListener('resize', schedule)
    }
    watched.add(el)
    const observer = new ResizeObserver(schedule)
    observer.observe(el)
    schedule()
    return () => {
      observer.disconnect()
      watched.delete(el)
      if (watched.size) return schedule()
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      document.documentElement.classList.remove(TUCKED)
    }
  }, [el])
}
