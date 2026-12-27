# Download a video of `/replay`, made in the visitor's browser

From tk's session. Ryan wants visitors to be able to download videos of the replay.

## Context

`scripts/movie.mjs` needs Chrome under Playwright, ffmpeg and a dev server, so only Ryan can make videos. tk-replay now has a second entry point, `tk-replay/record`, added in tk `51eb914`. It records in the visitor's browser: it seeks each frame through `useMovieSeek`'s `seek`, has the site draw the frame onto a canvas, and encodes it with WebCodecs. The result is an MP4 (H.264), or a WebM where the browser can't encode H.264. There's no server and no queue. mediabunny, the muxer, loads only when someone records. The tk demo records 300 frames at 1280×588 in about 7 s. See tk-replay's README, "Recording a video".

## Pin

Pin every tk package at dist `c34f433` (`c34f433b09540da9749d9f98f8d1e78366718b54`, tk `7276563`). Since `bc2f635` it adds:
- `tk-replay/record` (`51eb914`): `recordMovie`, `canRecord`, `drawCanvases`, `saveMovie`, and `movieTimes`, which is also exported from the main entry.
- `909d793`: your footgun, fixed. Only `ready: false` stops the clock's loop. A function is read each frame from the latest props, so an inline one no longer restarts the loop. The ref and `useCallback` workaround in `ReplayPage` can go, but needn't.
- `7276563`: `replayLayers`' `trailsProps` and `headsProps`, for ctbk. njt doesn't need them.

## Requirements

### Movie mode: canvases a recorder can read

- **Map pixels.** MapLibre clears its drawing buffer after compositing by default, so `drawImage` from its canvas gets nothing. When `movie` is set, pass `canvasContextAttributes: { preserveDrawingBuffer: true }` to `maplibregl.Map`; `createMap` can take a flag for it. Deck's overlay canvas (`interleaved: false`) already preserves its buffer, since luma.gl defaults to that. `overlay.getCanvas()` returns it.
- **Pixel ratio from the URL**: `?mv&px=1.5` sets MapLibre's `pixelRatio` and the overlay's `useDevicePixels` to 1.5. A frame of the iframe at the video's size divided by 1.5 then has canvases at exactly the video's size, whatever the visitor's screen. This matches movie.mjs's 1.5× drawing. Without `px`, keep `devicePixelRatio` as now; movie.mjs's `deviceScaleFactor: 1.5` gives the same result.
- **`window.__replay.draw(ctx)`**: paints the frame now shown onto a 2D context the size of the video. That means the background, `drawCanvases(ctx, [map.getCanvas(), overlay.getCanvas()])` (or `drawImage` each), and what movie mode shows as HTML:
  - the clock (`.now`);
  - the speed key;
  - the attribution: the basemap's credits and "Bus data: NJ TRANSIT". The basemap's licenses require credit in the video.

  Lay them out as `.movie` does, scaled by `px`, so a frame looks like movie.mjs's. The movie page knows `t`, the palette and the mode, so the drawing lives there, beside the DOM it mirrors, and the recorder stays generic.

### `/replay`: Download video

- A **Download video** button where `canRecord(w, h)` is true for the chosen size, and nowhere else.
  - `canRecord` is in `tk-replay/record`: `import()` it on the first click, or once the page is idle, to know whether to show the button.
- **A dialog with:**
  - the range: from the moment shown, for 30 min, 1 h or 3 h of the day, or until the day's end;
  - the video's length: 15, 30 or 60 s;
  - the size: square 1080×1080, landscape 1920×1080, or portrait 1080×1920;
  - the current view, carried over: `ll`, route filter, theme, trail and hold.
- **An iframe** of `/replay?mv&px=1.5&t=<from>&<the view's params>` at the size divided by 1.5, shown scaled down to fit (CSS `transform: scale`, which leaves its layout and canvases alone).
  - Keep it visible: a `display: none` or offscreen iframe can have its animation frames throttled, and then MapLibre's and deck's draws, and every seek, stall.
  - Wait for `iframe.contentWindow.__replay`, then record:

  ```ts
  const { recordMovie } = await import('tk-replay/record')
  const r = frame.contentWindow.__replay
  const video = await recordMovie({
    times: movieTimes(r.start, r.start + length, seconds, 30),
    seek: r.seek,
    draw: ctx => r.draw(ctx),
    width, height, fps: 30,
    onProgress, signal,
  })
  ```
- **Progress and cancel** (an `AbortController`). Cancelling removes the iframe.
- **When it's done**: a `<video>` preview, the size and length, and **Save**: `saveMovie(video, 'njt-replay-261220T0800-1h')`, or an `<a download>` on an object URL. Revoke the URL when the dialog closes.
- **Errors** (`recordMovie` throws messages fit to show, e.g. "This browser can't encode 1920×1080 video"; a seek that times out): show them in the dialog.

### Costs to note

A recording fetches the hours it covers, as watching them would, from the browser's cache when they were just watched. With the camera still, tiles load once. A 3-hour range in 30 s is 900 frames; expect about one deck draw plus one encode per frame.

## Acceptance

- **Chrome:** record 30 s of Dec 20, 8:00–9:00, at 1080×1080.
  - The video is 30 s at 1080×1080.
  - Frame *k* matches movie.mjs's frame *k* of the same range and query, `-w 1080 -h 1080 -s 30`. Compare the map and buses away from the overlays pixel by pixel. Overlay text may differ by font rasterization.
- **Cancel** part way: no video, no iframe left, and the page's own replay carries on.
- **Safari and Firefox:** say what `canRecord` gives at each size, and which codec comes out (an MP4 if H.264, else a WebM).
- With WebCodecs absent (e.g. `delete window.VideoEncoder` before load), there's no button.
- movie.mjs's frames are unchanged at `bc2f635` and at the new pin, without `px`. `preserveDrawingBuffer` doesn't change what a screenshot sees.
