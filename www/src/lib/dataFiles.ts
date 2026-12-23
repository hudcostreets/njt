/** The cleaned files deployed with the site at `/data/<name>`, for other sites and for download, each from its source in
 *  this repo (relative to `www/`). `scripts/data.ts` copies them into `dist/data/` and lists them in `/data/index.json`;
 *  `/files` shows them under `data/`. DOM-free: the Worker and the deploy script import it too. */
export const DATA_FILES: Record<string, string> = {
  'corridors.geojson': '../corridors/corridors.geojson',
  'routes.csv': '../ridership/routes.csv',
  'routes.json': '../ridership/routes.json',
  'stops.csv': '../ridership/stops.csv',
  'stops.geojson': '../ridership/stops.geojson',
}

/** `/data/index.json`: what the asset server can't list */
export const DATA_INDEX = 'index.json'

export interface DataFile {
  name: string
  size: number
  /** ISO time of the last commit that changed it */
  updated: string
}
