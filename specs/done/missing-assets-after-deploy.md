# A missing `/assets/*` file is a 404, and a chunk that fails to load reloads the page

From the tk session (`~/c/hccs/tk`), 2026-12-22. hbt found and fixed this in [`b443186`][hbt fix], and njt is set up the same way.

## Context

Two settings combine badly:
- `www/wrangler.jsonc` has `"not_found_handling": "single-page-application"`, so the asset server answers a path with no file with `index.html` and a 200.
- `www/worker/_headers` (copied into `dist/` by `pnpm deploy:worker`) marks every `/assets/*` response `Cache-Control: public, max-age=31536000, immutable`.

So a browser that asks for a chunk the server doesn't have gets `index.html`, marked immutable, and keeps it as that chunk for a year. That happens in two ways:
- **During a deploy.** A deploy takes a minute or so to reach every machine at Cloudflare's edge. A page whose HTML came from the new build can ask a machine still serving the old one for a new chunk. The browser then keeps HTML under that chunk's name, and every later visit that needs the chunk fails, until a build changes its hash.
- **A tab left open across a deploy.** It asks for one of the old build's lazy chunks (`App.tsx`'s `lazy(() => import(…))` pages), which is gone. That page then fails to render.

## Requirements

1. **The Worker answers a missing `/assets/*` file with a 404 nothing caches.**
   - In `www/wrangler.jsonc`, add `"/assets/*"` to `run_worker_first`, and update the comment above it, which says other static files skip the Worker.
   - In `www/worker/index.ts`, make this the first thing `fetch` does:
     ```ts
     if (url.pathname.startsWith('/assets/')) return serveAsset(request, env)
     ```
   - Copy `serveAsset` from hbt (`www/worker/index.ts`@`b443186`):
     ```ts
     /** A hashed build file, or a 404 nothing caches. The asset server answers a missing file with `index.html` (the SPA
      *  fallback), and `_headers` marks every `/assets/*` response `immutable` for a year: a browser asking for a new
      *  chunk before a deploy reached its edge would keep HTML as that chunk. */
     async function serveAsset(request: Request, env: Env): Promise<Response> {
       const response = await env.ASSETS.fetch(request)
       if (!(response.headers.get('content-type') ?? '').includes('text/html')) return response
       return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } })
     }
     ```
2. **A chunk that fails to load reloads the page, at most once a minute.** In `www/src/main.tsx`, before rendering (from hbt's `www/src/main.tsx`@`b443186`):
   ```ts
   // A lazy chunk that won't load means a deploy replaced this build (a tab left open across it, or a load inside the
   // seconds the deploy takes to reach the edges): reload into the new one, at most once a minute so a broken deploy
   // can't loop.
   window.addEventListener('vite:preloadError', () => {
     const last = Number(sessionStorage.getItem('preload-reload') ?? 0)
     if (Date.now() - last < 60_000) return
     sessionStorage.setItem('preload-reload', String(Date.now()))
     location.reload()
   })
   ```
   Vite fires `vite:preloadError` when a dynamic import or its preloaded dependencies fail to load.

## Implementation notes

- **Cost:** with `/assets/*` running the Worker first, every asset request becomes a Worker invocation, which counts toward the account's billed requests. Before, the asset server answered these requests without invoking the Worker. `serveAsset` does nothing but pass the request through, so CPU time stays negligible. hbt accepted the extra invocations. If they matter here, the other option is to drop `immutable` from `_headers` and keep only requirement 2. Browsers would then revalidate each chunk on every visit (a 304 each).
- njt has no e2e tests. hbt's Playwright tests for both requirements are in `www/e2e/assets.spec.ts`@`b443186`. A Worker unit test that `serveAsset` turns an HTML response into the 404 would cover requirement 1.

## Acceptance criteria

- Against `wrangler dev` serving the build, and on njt.hccs.dev after deploying:
  - `/assets/<anything>-0000missing.js` returns a 404 with `content-type: text/plain` and `cache-control: no-store`.
  - The page's entry script (`/assets/index-<hash>.js`, named in `/`'s HTML) still returns a 200 with a JavaScript content type and the year-long `immutable` header.
- In Chrome, block one lazy page's chunk the first time it's requested. The page should then load twice and render. DevTools' request blocking works for this, or a Playwright `page.route` as in hbt's `assets.spec.ts`.

[hbt fix]: https://github.com/hudcostreets/hudson-transit/commit/b443186

## Outcome (2026-12-23)

Both requirements, as specified:
- `www/wrangler.jsonc`: `/assets/*` is in `run_worker_first` (the comment above it updated). `www/worker/index.ts`: `fetch` starts with `serveAsset`, which takes the assets binding rather than `env`, so a unit test can pass a fake one.
- `www/src/main.tsx`: the `vite:preloadError` reload, as above.

Checks:
- `www/test/worker.test.ts`: a build file passes through with its headers; a missing one (the fake asset server answers it with HTML) is a 404, `text/plain`, `no-store`.
- Against `wrangler dev` serving the build: the entry script returned 200, `text/javascript`, `public, max-age=31536000, immutable`; `/assets/MapPage-0000missing.js` a 404, `text/plain`, `no-store`.
- Playwright (system Chrome) aborted the `/data` page's lazy chunk the first time it was requested: the chunk was requested twice, the page loaded twice and rendered, and `sessionStorage` held `preload-reload`. The script isn't committed; njt has no e2e tests yet.
- The same checks on njt.hccs.dev after the next deploy.
