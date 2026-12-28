# Download a video of `/replay`, made in the visitor's browser

From tk's session. Ryan wants visitors to be able to download videos of the replay.

## Context

`scripts/movie.mjs` needs Chrome under Playwright, ffmpeg and a dev server, so only Ryan can make videos. tk-replay now has a second entry point, `tk-replay/record`, added in tk `51eb914`. It records in the visitor's browser: it seeks each frame through `useMovieSeek`'s `seek`, has the site draw the frame onto a canvas, and encodes it with WebCodecs. The result is an MP4 (H.264), or a WebM where the browser can't encode H.264. There's no server and no queue. mediabunny, the muxer, loads only when someone records. The tk demo records 300 frames at 1280×588 in about 7 s. See tk-replay's README, "Recording a video".

## Pin

Pin every tk package at dist `0f0c40d` (tk `71a4a93`), and add `tk-movie` at the same commit. Since `c34f433`, tk moved the recorder into `tk-movie`, so one page contract serves three exporters: this in-browser recorder, the `tk-movie-render` CLI (Playwright, ffmpeg), and later a hosted export shared by HCCS sites (`tk-movie/worker`, a separate spec).
- `tk-movie` (main entry, no mediabunny): `movieTimes`, `paintDom` (njt's, with `scale` defaulting to the context's width over `root`'s), `drawCanvases`.
- `tk-movie/react`: `useMoviePage(page | null)` puts the page on `window.__movie`.
- `tk-movie/record` (loads mediabunny): `recordPage`, `recordMovie`, `canRecord`, `saveMovie`. `tk-replay/record` is gone.
- `tk-movie-render -w W -h H -s PX [-g] [-c chrome] URL OUT.mp4|DIR`: a directory gets PNG frames and `movie.json`.

## The page contract

```ts
window.__movie = {
  frames: number,             // from the page's own URL
  fps: number,
  seek(i): Promise<void>,     // frame index; resolves once drawn
  draw?(ctx): void,           // for recording in the browser
}
```

Movie mode reads its plan from its URL: `?mv&clip=261220T0800-261220T0900&mlen=30&cfps=30` (ctbk's names), with `px` for the canvases' pixel ratio and the view's own params. `times = movieTimes(from, to, mlen, cfps)`, and `seek(i)` is `useMovieSeek`'s `seek(times[i])`. Everything comes from the URL, so a URL describes a whole movie, the same from every exporter.

## Requirements

### Movie mode: canvases a recorder can read

- **Map pixels.** MapLibre clears its drawing buffer after compositing by default, so `drawImage` from its canvas gets nothing. When `movie` is set, pass `canvasContextAttributes: { preserveDrawingBuffer: true }` to `maplibregl.Map`; `createMap` can take a flag for it. Deck's overlay canvas (`interleaved: false`) already preserves its buffer, since luma.gl defaults to that. `overlay.getCanvas()` returns it.
- **Pixel ratio from the URL**: `?mv&px=1.5` sets MapLibre's `pixelRatio` and the overlay's `useDevicePixels` to 1.5. A frame of the iframe at the video's size divided by 1.5 then has canvases at exactly the video's size, whatever the visitor's screen. This matches movie.mjs's 1.5× drawing. Without `px`, keep `devicePixelRatio` as now; movie.mjs's `deviceScaleFactor: 1.5` gives the same result.
- **`draw(ctx)`** (in `__movie`): paints the frame now shown onto a 2D context the size of the video, through `tk-movie`'s `paintDom`. That means the background, `drawCanvases(ctx, [map.getCanvas(), overlay.getCanvas()])` (or `drawImage` each), and what movie mode shows as HTML:
  - the clock (`.now`);
  - the speed key;
  - the attribution: the basemap's credits and "Bus data: NJ TRANSIT". The basemap's licenses require credit in the video.

  Lay them out as `.movie` does, scaled by `px`, so a frame looks like movie.mjs's. The movie page knows `t`, the palette and the mode, so the drawing lives there, beside the DOM it mirrors, and the recorder stays generic.

### `/replay`: Download video

- A **Download video** button where `canRecord(w, h)` is true for the chosen size, and nowhere else.
  - `canRecord` is in `tk-movie/record`: `import()` it on the first click, or once the page is idle, to know whether to show the button.
- **A dialog with:**
  - the range: from the moment shown, for 30 min, 1 h or 3 h of the day, or until the day's end;
  - the video's length: 15, 30 or 60 s;
  - the size: square 1080×1080, landscape 1920×1080, or portrait 1080×1920;
  - the current view, carried over: `ll`, route filter, theme, trail and hold.
- **An iframe** of `/replay?mv&px=1.5&t=<from>&<the view's params>` at the size divided by 1.5, shown scaled down to fit (CSS `transform: scale`, which leaves its layout and canvases alone).
  - Keep it visible: a `display: none` or offscreen iframe can have its animation frames throttled, and then MapLibre's and deck's draws, and every seek, stall.
  - Wait for `iframe.contentWindow.__movie`, then record every frame at the page's fps through its `draw`:

  ```ts
  const { recordPage } = await import('tk-movie/record')
  const video = await recordPage(frame.contentWindow.__movie, { width, height, onProgress, signal })
  ```
- **Progress and cancel** (an `AbortController`). Cancelling removes the iframe.
- **When it's done**: a `<video>` preview, the size and length, and **Save**: `saveMovie(video, 'njt-replay-261220T0800-1h')`, or an `<a download>` on an object URL. Revoke the URL when the dialog closes.
- **Errors** (`recordMovie` throws messages fit to show, e.g. "This browser can't encode 1920×1080 video"; a seek that times out): show them in the dialog.

### Costs to note

A recording fetches the hours it covers, as watching them would, from the browser's cache when they were just watched. With the camera still, tiles load once. A 3-hour range in 30 s is 900 frames; expect about one deck draw plus one encode per frame.

## Acceptance

- **Chrome:** record 30 s of Dec 20, 8:00–9:00, at 1080×1080.
  - The video is 30 s at 1080×1080.
  - Frame *k* matches `tk-movie-render`'s frame *k* of the same URL, `-w 1080 -h 1080 -s 1.5 -g`. Compare the map and buses away from the overlays pixel by pixel. Overlay text may differ by font rasterization.
- **Cancel** part way: no video, no iframe left, and the page's own replay carries on.
- **Safari and Firefox:** say what `canRecord` gives at each size, and which codec comes out (an MP4 if H.264, else a WebM).
- With WebCodecs absent (e.g. `delete window.VideoEncoder` before load), there's no button.
- movie.mjs's frames are unchanged at `bc2f635` and at the new pin, without `px`. `preserveDrawingBuffer` doesn't change what a screenshot sees. Once movie mode has `__movie`, movie.mjs (and `__replay`) can give way to `tk-movie-render`.

## Done

Built at tk dist `0f0c40d` (tk `71a4a93`), every tk package pinned there, with `tk-movie` added.

**Movie mode** (`ReplayPage`):
- **The plan is in the URL**: `?mv&clip=<from>-<to>&mlen=<s>&cfps=<fps>`. Its frames are `movieTimes(from, to, mlen, cfps)`, skipping any moment with nothing captured, so a range with a gap makes a shorter video.
- **`useMoviePage`** puts `{ frames, fps, seek(i), draw }` on `window.__movie`. `seek(i)` is `useMovieSeek`'s seek to frame *i*'s moment; `draw` is `tk-movie`'s `paintDom` over the `.movie` element.
- **Drawing**: `px` sets MapLibre's `pixelRatio` and deck's `useDevicePixels`, and MapLibre keeps its drawing buffer in movie mode.
- **Credits**: the (i) is hidden in movie mode, where the credits stay open. MapLibre's own rule had outranked the first version of that selector, so the (i) used to cover "OpenStreetMap" in movie.mjs's frames.
- **Removed**: `window.__replay`, `scripts/movie.mjs` and njt's own `paintDom`. The README now records with `tk-movie-render`.

**Download video** (`components/DownloadVideo.tsx`, `lib/videoPlan.ts`):
- **The button**: a round download icon at the end of the player row, with a mouse-only tip. It shows wherever `VideoEncoder` exists.
- **The dialog**: covering 30 min / 1 hour / 3 hours / to the day's end, from the minute shown; lasting 15 s / 30 s / 1 min; square, landscape or portrait.
  - Sizes `canRecord` refuses are disabled, with a tip, rather than the button hidden: the recorder loads when the dialog opens.
  - The end is clamped to the day's end and to the last hour captured.
  - The summary gives the range, its length and the frame count.
- **The iframe**: `movieUrl` builds the movie page's URL with `px=1.5`, the plan, `ll` (always written out), `r`, `T`, and `x`. `x` is the speed nearest the video's pace, which sizes the trails as watching at that speed would.
  - The iframe is the video's size over 1.5, scaled to fit 360 px (less on narrow screens), and takes no pointer events.
- **Recording**: wait up to a minute for its `__movie`, then `recordPage`, with progress as "Frame k of n" and Cancel.
  - Opening the dialog pauses the page's own replay, which would otherwise compete with the recording for frames.
  - Closing the dialog (×, Escape) cancels a recording and revokes a finished video's URL.
- **When done**: a `<video>` preview, its size, length, file size and container; **Save** (`saveMovie`, named like `njt-replay-261220T0800-1h`); **Make another**.

**Checked** (Chrome under Playwright, GPU):
- **The acceptance video**: Dec 20 8:00–9:00 at 1080×1080 in 30 s recorded in 18 s. ffprobe: H.264 High, 1080×1080, 30 fps, 900 frames, 30.000 s, 12.1 MB.
- **Drawn frames vs screenshots**: 12 frames through `__movie.draw` match `tk-movie-render -w 1080 -h 1080 -s 1.5 -g -c chrome` exactly across the map's middle (max difference 0). 0.5–0.7% of pixels differ by more than 8/255, all in the overlays' text rasterization.
- **Against the old baseline**: `tk-movie-render`'s frames are byte-identical to movie.mjs's at this commit. Both differ from movie.mjs's frames before this work only in the credits strip, where the (i) is now hidden.
- **Repeatability**: two SwiftShader renders were byte-identical.
- **Cancel** part way leaves no iframe and returns to the dialog's choices. Escape closes the dialog.
- **Without WebCodecs** (`delete window.VideoEncoder` before load), there's no button.
- **Phones** (Pixel 7, dark and light): the dialog fits, and a portrait recording's preview fits.
- **Safari and Firefox: not checked.** The Playwright WebKit (2311) and Firefox (1532) builds on this machine are older than playwright-core 1.66.1 expects (2413, 1589). WebKit fails on a protocol setting; Firefox loads but never renders the page. `pw-install webkit firefox` would fetch matching builds.
- **Cost**: the recorder and mediabunny are a separate 66 kB (gzip) chunk, loaded only when the dialog opens.

## Framing (after the first deploy)

A phone's first video showed about twice the area it was framed on, with a key too small to read on a phone: the movie page was the video's size over a fixed 1.5, so 720 × 1280 CSS px against a 380 × 540 map, and its overlays were sized for that page. Now:
- **The download button frames the video on the map**: a white frame in the video's shape, as large as fits, with the rest dimmed. The map moves and zooms under it, and stays focused meanwhile (`focusToZoom`'s `hold`), so one finger moves it on a phone. The frame shows the movie page's clock, key and credits at their place and size. The timeline still picks the start.
- **The movie page is the frame's size** (at least 360 CSS px on its short side, so the clock and key don't crowd a small frame), zoomed in by however much larger it is, and `px` is the video's width over the page's. So the video looks as the frame does, at any resolution.
- **Options**, below the player and remembered in `localStorage`: shape (square, wide, tall; the default is the one nearest the map's), resolution (540, 720 or 1080 on the short side, each with its size), how much of the day, and how long.
- **The overlays follow the page's width** (a `movie` container query): a phone-sized page looks like the map on a phone; at 600 CSS px and up, the clock and key are the larger ones from before, so `tk-movie-render` runs like the README's are unchanged.
- **The size estimate** is mediabunny's target bitrate at tk-movie's `'high'` quality, so it is shown as "up to". A phone's hardware encoder hit it exactly (22.9 MB for 1080 × 1920 × 30 s). Desktop Chrome encodes at a fixed quantizer, and the dark map came to about half (1.5 MB against 3.1 MB for 540 × 960 × 15 s).

**Checked**: at Pixel 7 size, a tall 540 × 960 recording's first frame matches the frame's preview in extent and layout. The map's labels and dots are smaller in the video, since the 285 px frame is drawn on a 360 px page. On desktop (1470 px wide), the frame is wide by default, 1168 × 657, on a page that size. Closing restores the live clock, and the map lets go after a scroll.

## On a phone, and the credits (after framing)

Trying it on a phone turned up these:
- **The options were off screen.** The button opened them below the player, past the bottom of a phone's screen, so it looked like a toggle for the frame alone. Now it is a disclosure, like `<details>`: a ▸ beside the download arrow turns ▾ while the options are open. Opening scrolls them into view, as far as it can without pushing the map's top off the screen. The panel puts "Make the video" and its summary first, under a one-line instruction.
- **Swipes on the map moved it while framed.** Now only the frame takes gestures: around it, the dimmed bands (`.video-mask`, which replace the frame's box shadow) catch touches and wheel turns, so they scroll the page.
- **Scrolling past the speed slider or the timeline moved them.** A browser moves a range input to where a finger lands, before it knows the finger is scrolling. `lib/sidewaysRange.ts` makes them move only for a sideways drag, on a touch screen. The input stops taking pointer events, and its parent takes them, with `touch-action: pan-y`. The keyboard still moves it, and so do a mouse's clicks and drags.
- **use-kbd's SpeedDial covered the download button** when the button was within about 60 px of the screen's bottom. `lib/clearOfSpeedDial.ts` hides the dial while it would cover the button or the panel.
- **MapLibre's own credits** open with the map, over where the frame's are, until it's first moved. Framing folds them.
- **The credits clashed** in a dark video, white as MapLibre draws them. They now sit on the clock's and key's veil, in the theme's text color. A new option, **Credits**, is remembered with the rest:
  - **First 5 s**, the default: then they fade out over a second.
  - **Throughout.**
  - **Off**: the panel shows the credit line to paste where the video is shared.

  OpenStreetMap's attribution guidelines ask only that a video's credit be "on screen long enough to be read", or in its end credits or description, with openstreetmap.org/copyright. OpenFreeMap asks videos to credit "OpenFreeMap © OpenMapTiles Data from OpenStreetMap". The movie page gets the option as `cr`, the seconds they show (`0`: none; no `cr`: throughout). It fades them by `--credits-alpha`, which it sets before drawing each frame, as the alpha of their colors: `paintDom` draws a color's alpha but not `opacity`. With no credits, the key moves down to where they were.
- **Wide pages' larger key** never applied after framing landed: the `@container` rules were less specific than the base ones. They are nested now.

The `/replay` heading was "Live bus map" here, then "Every bus, replayed" (in step with the home page's "Every bus, live"), as it replays a past day.

**Checked** (Chrome under Playwright, Pixel 7):
- **Swipes:** before the fix, a swipe up from the slider's left set it to 15 s, and one across the timeline seeked to 3:04 AM. After it, swipes up and down scroll the page and leave both alone, and sideways drags still move them.
- **Opening** with the button near the screen's bottom scrolls the map to the top, with "Make the video" in view under the player. A second tap closes the options.
- **While framed,** a swipe on the band beside the frame scrolls the page and leaves the map's view alone; one in the frame moves the map.
- **The SpeedDial** is hidden wherever the button would be under it.
- **A 540 × 960, 15 s recording** with "First 5 s": the credits are full at 1 s, half faded at 5.5 s, and gone by 8 s.
- **The movie page:** at 1072 × 603, the key is at 52 px from the bottom, 0.88 rem; at 360 × 640, at 58 px, 0.8 rem. With `cr=0`, the credits are hidden and the key sits at 24 px and 12 px.
- **On desktop** (in Chrome), the options open below the player. The slider keeps the browser's own mouse handling.
