/**
 * Click (or tap) a map to use it; until then, scrolling passes over it and moves the page. Any MapLibre map, however
 * it's rendered; nothing here is specific to this site.
 *
 * MapLibre's own "cooperative gestures" do the blocking: while they're on, zooming takes ⌘/ctrl + scroll or a trackpad
 * pinch, and panning by touch takes two fingers. This turns them off when the map is focused.
 *
 * MapLibre shows its hint ("Tap the map to…") on every gesture it blocks, which on a phone means every page scroll that
 * starts on the map. Here it shows only when it can help (`hintPolicy`), and never again once the map has been used.
 */
import type { Map } from 'maplibre-gl'

const { abs } = Math

/** Scroll this far with the map focused (so from outside it), and the map lets go */
const RELEASE_PX = 60
/** After a hint, none for this long */
const QUIET_MS = 15_000
/** A hint lasts as long as its gesture: until no gesture has been blocked for this long */
const GAP_MS = 400
/** Set once the map has been clicked or tapped: whoever did that knows how, here and on later visits */
const USED_KEY = 'focusToZoom.used'

const CLICK = 'Click the map to zoom by scrolling'

/** Spread into the map's constructor options */
export const FOCUS_TO_ZOOM = {
  cooperativeGestures: true,
  locale: {
    'CooperativeGesturesHandler.WindowsHelpText': CLICK,
    'CooperativeGesturesHandler.MacHelpText': CLICK,
    'CooperativeGesturesHandler.MobileHelpText': 'Tap the map to move it with one finger',
  },
}

/** A gesture the map blocked: a scroll wheel's, or a one-finger drag, `dx` and `dy` CSS px from where it started */
export type Blocked = { kind: 'wheel' } | { kind: 'touch', dx: number, dy: number }

/**
 * Whether a blocked gesture is someone trying to move the map, rather than the page: a drag mostly sideways, which can't
 * be scrolling the page. One up or down, wherever it starts on the map (often near its edges, the only page left to
 * grab), is a page scroll. A scroll wheel's might be either.
 */
export const meantForMap = (g: Blocked): boolean => g.kind === 'wheel' || (abs(g.dx) > 12 && abs(g.dx) > 1.5 * abs(g.dy))

/**
 * Decides, gesture by gesture, whether MapLibre's hint shows: for a gesture `meantForMap`, then not for `quietMs`. Once
 * shown, it stays for the rest of that gesture.
 */
export function hintPolicy({ quietMs = QUIET_MS, gapMs = GAP_MS }: { quietMs?: number, gapMs?: number } = {}) {
  let hintingUntil = -Infinity
  let quietUntil = -Infinity
  return (g: Blocked, now: number): boolean => {
    if (now < hintingUntil) {
      hintingUntil = now + gapMs
      return true
    }
    if (now < quietUntil || !meantForMap(g)) return false
    hintingUntil = now + gapMs
    quietUntil = now + quietMs
    return true
  }
}

/** `localStorage`, where a page may use it */
const stored = {
  get: (key: string) => { try { return localStorage.getItem(key) } catch { return null } },
  set: (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* private mode, a sandboxed frame */ } },
}

/**
 * Focus `map` on a press anywhere in `root`. Let go on a press outside it, or once the page has scrolled on, so that the
 * map never catches a page scroll it was focused for earlier.
 * @param root The map's frame, including anything drawn over the map, like a popup
 * @param onChange Called with whether the map is focused, to show it
 * @returns `stop`, to call before removing the map; `hold`, to keep it focused for a while, e.g. while a video is framed on it
 */
export function focusToZoom(map: Map, root: HTMLElement, onChange: (focused: boolean) => void): { stop: () => void, hold: (on: boolean) => void } {
  let focused = false
  let held = false
  let scrollY = 0
  let used = stored.get(USED_KEY) === '1'
  const set = (next: boolean) => {
    if (next) {
      scrollY = window.scrollY
      if (!used) stored.set(USED_KEY, '1')
      used = true
    }
    if (next === focused) return
    focused = next
    // In fullscreen, `FullscreenControl` has them off already, and restores what it found on the way out
    if (focused) map.cooperativeGestures.disable()
    else if (!document.fullscreenElement) map.cooperativeGestures.enable()
    onChange(focused)
  }
  // Touch scrolls don't send `mousedown`; taps do
  const onPress = (e: MouseEvent) => { if (!held) set(root.contains(e.target as Node)) }
  const onScroll = () => { if (focused && !held && !document.fullscreenElement && Math.abs(window.scrollY - scrollY) > RELEASE_PX) set(false) }
  // MapLibre fires this, then shows its hint, unless `.hint-quiet` (on the map's container) hides it
  const hint = hintPolicy()
  let start: { x: number, y: number } | null = null
  const onTouch = (e: TouchEvent) => {
    const [t] = e.touches
    start = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null
  }
  const onBlocked = ({ gestureType, originalEvent }: { gestureType: 'wheel_zoom' | 'touch_pan', originalEvent: WheelEvent | TouchEvent }) => {
    const t = 'touches' in originalEvent ? originalEvent.touches[0] : undefined
    const g: Blocked = gestureType === 'wheel_zoom' ? { kind: 'wheel' } : { kind: 'touch', dx: t && start ? t.clientX - start.x : 0, dy: t && start ? t.clientY - start.y : 0 }
    map.getContainer().classList.toggle('hint-quiet', used || !hint(g, performance.now()))
  }
  map.getContainer().classList.add('hint-quiet')
  map.on('cooperativegestureprevented', onBlocked)
  // Capture: the map stops some presses from bubbling, and this has to see a touch before MapLibre does
  document.addEventListener('mousedown', onPress, true)
  root.addEventListener('touchstart', onTouch, { capture: true, passive: true })
  window.addEventListener('scroll', onScroll, { passive: true })
  return {
    stop: () => {
      map.off('cooperativegestureprevented', onBlocked)
      document.removeEventListener('mousedown', onPress, true)
      root.removeEventListener('touchstart', onTouch, true)
      window.removeEventListener('scroll', onScroll)
    },
    // Let go as it would have after a press: on the next one outside, or a scroll from here
    hold: (on: boolean) => {
      held = on
      if (on) set(true)
      else scrollY = window.scrollY
    },
  }
}
