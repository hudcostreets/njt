import { CATALOG, type Dataset, HOLDERS } from '../lib/catalog'

/** Off-site links open in a new tab; this site's own (files, maps) don't */
const external = (href: string) => /^https?:/.test(href) ? { target: '_blank', rel: 'noreferrer' } : {}

function Row({ what, covers, source, holder, links }: Dataset) {
  const { name, href } = HOLDERS[holder]
  return (
    <tr className={holder}>
      <td className="what">{what}</td>
      <td className="covers">{covers}</td>
      <td className="source">{source}</td>
      <td className="where">
        <a className="holder" href={href} {...external(href)}>{name}</a>
        <span className="links">{links.map(l => <a key={l.href} href={l.href} {...external(l.href)}>{l.label}</a>)}</span>
      </td>
    </tr>
  )
}

export default function DataPage() {
  return <>
    <div className="prose catalog-intro">
      <h1>Where to find the data</h1>
      <p>
        NJ TRANSIT and PATH ridership and service data, cleaned and ready to use, by how detailed it is: what this site
        keeps, what others have published, and what&rsquo;s still only in the PDFs we got by public-records request.
      </p>
    </div>
    {CATALOG.map(({ id, title, rows }) => (
      <section key={id} id={id}>
        <h2>{title}</h2>
        <div className="scroll">
          <table className="catalog">
            <thead><tr><th>Data</th><th>Covers</th><th>From</th><th>Where</th></tr></thead>
            <tbody>{rows.map(row => <Row key={row.what} {...row} />)}</tbody>
          </table>
        </div>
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
        totals in the <a href={HOLDERS.explorer.href} target="_blank" rel="noreferrer">NJ Ridership Explorer</a>.
      </p>
      <p>
        <b>Only the bus feeds are archived here.</b> NJ TRANSIT&rsquo;s live rail and light rail feeds aren&rsquo;t.
      </p>
    </section>
  </>
}
