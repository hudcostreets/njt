import { useEffect } from 'react'
import { useQueries } from '@tanstack/react-query'
import { CatalogTable, fetchCatalog, mergeCatalogs, type Mode, type Peer, PeerFailed } from 'tk-catalog'
import { CATALOG, HERE } from '../lib/catalog'

/** Other sites whose catalogs this page lists beside its own (pa.hccs.dev's, once it publishes one) */
const PEERS: Peer[] = []

/** `sections.ts`'s ids, where they aren't the mode's own, so their `?p=` codes keep working */
const SECTION: Partial<Record<Mode, string>> = { 'commuter-rail': 'rail' }

/**
 * A peer's link to one of this site's rows (`/data#rail-stations`). The page renders after the browser looked for the
 * row, so navigate to it again once it's there: the browser then scrolls to it and makes it the `:target`.
 */
function useLinkedRow() {
  useEffect(() => {
    const { hash, pathname, search } = location
    if (!hash || !document.getElementById(decodeURIComponent(hash.slice(1)))) return
    history.replaceState(history.state, '', pathname + search)
    location.replace(hash)
  }, [])
}

export default function DataPage() {
  const peers = useQueries({ queries: PEERS.map(p => ({ queryKey: ['catalog', p.catalog], queryFn: () => fetchCatalog(p.catalog) })) })
  const groups = mergeCatalogs(CATALOG, peers.flatMap(q => q.data ?? []), { here: HERE })
  useLinkedRow()
  return <>
    <div className="prose catalog-intro">
      <h1>Where to find the data</h1>
      <p>
        NJ TRANSIT and PATH ridership and service data, cleaned and ready to use, by how detailed it is: what this site
        keeps, what others have published, and what&rsquo;s still only in the PDFs we got by public-records request.
      </p>
    </div>
    {peers.map((q, i) => q.isError && <PeerFailed key={PEERS[i].catalog} peer={PEERS[i]} />)}
    {groups.map(({ mode, rows }) => (
      <section key={mode.id} id={SECTION[mode.id] ?? mode.id}>
        <h2>{mode.title}</h2>
        <CatalogTable rows={rows} />
      </section>
    ))}
    <section id="about-data" className="prose">
      <h2>About this list</h2>
      <p>
        <b>This site&rsquo;s files</b> open in <a href="/files">Files</a>, which previews them (CSV and Parquet as
        tables, JSON as a tree) and downloads them. Those under <code>/data/</code> and <code>/api/</code> keep fixed
        addresses, and any site can read them.
      </p>
      <p>
        <b>Fiscal years run July to June:</b> FY2026 is July 2025 through June 2026.
      </p>
      <p>
        <b>Bus riders by route for 2018–2023 are in two places:</b> monthly averages by kind of day here, and fiscal-year
        totals in the <a href={CATALOG.holders.explorer.url} target="_blank" rel="noreferrer">NJ Ridership Explorer</a>.
      </p>
      <p>
        <b>Only the bus feeds are archived here.</b> NJ TRANSIT&rsquo;s live rail and light rail feeds aren&rsquo;t.
      </p>
    </section>
  </>
}
