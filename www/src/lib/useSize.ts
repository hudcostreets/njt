import { useEffect, useState } from 'react'
import type { Dims } from './videoPlan'

const measure = (el: HTMLElement): Dims => ({ width: el.offsetWidth, height: el.offsetHeight })

/** An element's size, in CSS pixels, as it changes; null without one */
export function useSize(el: HTMLElement | null): Dims | null {
  const [seen, setSeen] = useState<{ el: HTMLElement, size: Dims } | null>(null)
  useEffect(() => {
    if (!el) return
    // Called once on observing, then on each change
    const observer = new ResizeObserver(() => setSeen(s => {
      const size = measure(el)
      return s?.el === el && s.size.width === size.width && s.size.height === size.height ? s : { el, size }
    }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [el])
  // Until the observer's first call, as it is now
  return !el ? null : seen?.el === el ? seen.size : measure(el)
}
