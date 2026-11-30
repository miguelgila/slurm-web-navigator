# Frontend

React + TypeScript single-page app, built with Vite. The production build is a set of static
files in `dist/` that the backend serves from `/`. All API calls are relative (`/api/...`).

## Develop

```sh
npm ci
npm run mock      # fake API on :8080: a 5,000-node cluster, a stale 600-node one, and one that is down (503)
npm run dev       # http://localhost:5173, proxies /api to :8080
```

Point `npm run dev` at a real backend instead by running the backend on :8080 and skipping the mock.
`MOCK_DELAY_MS=500 npm run mock` adds latency, `PORT=9000` changes the port.

## Checks

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

## Layout

```
src/api/types.ts    API types, mirror of the contract in the design doc. Keep in sync with the backend.
src/api/store.ts    polling cache: ETag/304, pause when the tab is hidden, keeps last data on errors
src/api/hooks.ts    per-cluster hooks (useClusterData("nodes"), useJobDetail(id), ...)
src/lib/            pure logic, unit tested: formatting, hostlists, filters, sorting, canvas layout, router
src/components/     table (virtualised), node map (canvas), drawers, small UI pieces
src/views/          one file per tab: Overview, Nodes, Jobs, Accounts, Partitions, Reservations, Qos
src/styles.css      all styles; colours are CSS custom properties, light and dark
mock/server.mjs     development API with generated data, no dependencies
```

## Notes

- Routing is hash based: `#/c/<cluster>/<view>?filters`. Every filter, sort, colour mode and open
  drawer lives in the URL, so links can be shared.
- Only the data the current view needs is polled, at the cluster's `poll_interval`.
- The node map draws on a `<canvas>` sized to the viewport and redraws only the visible region.
  Node state colours are defined once in `src/lib/colors.ts` and used by the canvas and the legends.
  Problem states also carry a glyph (cross, slash, dot, ring) so colour is never the only cue.
- Node map keys: arrow keys move, Enter opens details, `+`/`-` (or Ctrl/Cmd + wheel) change density.
  Clicking a group label, or "show on map" in a job or reservation, filters to exactly those nodes
  (`hosts=` in the URL); the search box matches names by substring, glob or hostlist, and every
  word must match (`nid001 down`).
- Job scripts are fetched only when "Show script" is pressed (the backend asks accounting live)
  and kept for the session; they are never polled.
- Ages and live progress use the server's clock (from the HTTP `Date` header), not the browser's.
