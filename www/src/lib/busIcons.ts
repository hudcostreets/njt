/** Buses drawn as arrows (`BusShape`): `IconLayer` icons, white, to be tinted, each centered where its bus is */
const { acos, PI } = Math

/** A dot's radius, in the atlas' pixels */
const R = 32
/** An arrow's point, from its dot's center */
const TIP = 1.75 * R
/** A ring's width, outside its icon: as wide, for its dot, as the dots' (`ScatterplotLayer`'s) */
const RING = .15 * R
/** Each icon's square */
const SIZE = 128

/** Icon names: a dot, for a bus going nowhere; an arrow, pointing east; and each, a ring wider, drawn under it */
export type BusIcon = 'dot' | 'arrow' | 'dot-ring' | 'arrow-ring'
const ICONS: readonly BusIcon[] = ['dot', 'arrow', 'dot-ring', 'arrow-ring']

export const BUS_ICONS: Record<BusIcon, { x: number, y: number, width: number, height: number, mask: true }> = Object.fromEntries(ICONS.map((name, i) => [name, { x: i * SIZE, y: 0, width: SIZE, height: SIZE, mask: true }])) as never

/** An icon's size, in `IconLayer`'s terms (its square's height), for a dot of `radius` pixels */
export const iconSize = (radius: number): number => radius * SIZE / R

let atlas: HTMLCanvasElement | null = null

/** The icons, drawn once */
export function busAtlas(): HTMLCanvasElement {
  if (atlas) return atlas
  const canvas = document.createElement('canvas')
  canvas.width = ICONS.length * SIZE
  canvas.height = SIZE
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = ctx.strokeStyle = '#fff'
  ctx.lineJoin = 'round'
  const c = SIZE / 2
  // The point, where the lines from the tip touch the dot
  const touch = acos(R / TIP)
  ICONS.forEach((name, i) => {
    ctx.save()
    ctx.translate(i * SIZE, 0)
    ctx.beginPath()
    if (name.startsWith('arrow')) {
      ctx.moveTo(c + TIP, c)
      ctx.arc(c, c, R, touch, 2 * PI - touch)
      ctx.closePath()
    } else ctx.arc(c, c, R, 0, 2 * PI)
    ctx.fill()
    if (name.endsWith('ring')) {
      ctx.lineWidth = 2 * RING
      ctx.stroke()
    }
    ctx.restore()
  })
  return atlas = canvas
}
