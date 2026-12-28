import { PathLayer } from '@deck.gl/layers'

/**
 * `PathLayer`s for trails that fade (by their colors' alpha) whose fragments are the nearer the more opaque they are, from
 * `near` to `far` in the depth buffer, so that where trails run together only about the newest of them draws: they don't
 * all add up, as translucent lines do, into one brighter than any. Drawn with `TRAIL_DEPTH`; anything drawn over them
 * needs `OVER_TRAILS`. With `near` and `far` lower than another's, one layer's trails draw over that one's
 */
function nearerWhenOpaque(name: string, near: number, far: number) {
  return class extends PathLayer {
    static layerName = name
    getShaders() {
      const shaders = super.getShaders()
      const inject = shaders.inject ?? {}
      return {
        ...shaders,
        inject: {
          ...inject,
          'fs:DECKGL_FILTER_COLOR': `${inject['fs:DECKGL_FILTER_COLOR'] ?? ''}\n  gl_FragDepth = ${near.toFixed(3)} + ${(far - near).toFixed(3)} * (1.0 - color.a);\n`,
        },
      }
    }
  }
}

export const TrailLayer = nearerWhenOpaque('TrailLayer', .5, .99)
/** Over `TrailLayer`'s trails */
export const LitTrailLayer = nearerWhenOpaque('LitTrailLayer', .01, .49)

export const TRAIL_DEPTH = { depthWriteEnabled: true, depthCompare: 'less' } as const
export const OVER_TRAILS = { depthWriteEnabled: false, depthCompare: 'always' } as const
