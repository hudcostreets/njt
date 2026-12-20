import { useSyncExternalStore } from 'react'
import { PALETTES, type Mode, type Palette } from './palette'

const prefersLight = window.matchMedia('(prefers-color-scheme: light)')

const mode = (): Mode => {
  const theme = document.documentElement.getAttribute('data-theme')
  return theme === 'light' || (theme === 'system' && prefersLight.matches) ? 'light' : 'dark'
}

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  prefersLight.addEventListener('change', onChange)
  return () => {
    observer.disconnect()
    prefersLight.removeEventListener('change', onChange)
  }
}

/** The theme in effect (`system` resolved), and its colors, for things CSS variables can't reach: the map, Plotly. */
export function useMode(): { mode: Mode, palette: Palette } {
  const m = useSyncExternalStore(subscribe, mode)
  return { mode: m, palette: PALETTES[m] }
}
