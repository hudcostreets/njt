import { BrowserRouter } from 'react-router-dom'
import { FileTree, type ViewerEntry } from '@rdub/file-tree/react'
import { CsvViewer } from '@rdub/file-tree/renderers/csv'
import { renderJsonTree } from '@rdub/file-tree/renderers/json'
import { ParquetViewer } from '@rdub/file-tree/renderers/parquet'
import { HttpStore } from '@rdub/file-tree/stores/http'

// Served by the `njt-www` Worker: the R2 bucket `njt`, and `data/` from the site's own `/data/*` (`worker/index.ts`)
const store = HttpStore('/api/files', { describe: 'njt.hccs.dev' })

const VIEWERS: readonly ViewerEntry<never>[] = [
  { id: 'gtfs-rt', match: ({ ext }) => ext === 'pb', load: () => import('../components/GtfsRtViewer') },
]

export default function FilesPage() {
  return (
    <BrowserRouter>
      <div className="files-intro">
        <h1>Files</h1>
        <p>
          Exactly what NJ TRANSIT&rsquo;s bus feeds returned since December 19, 2026, unmodified, and the cleaned data
          this site shows. Dates and times in file names are UTC. <a href="/data">Data</a> lists what&rsquo;s here and
          elsewhere, by mode.
        </p>
        <dl>
          <dt><code>data/</code></dt><dd>Cleaned ridership (by route and month, and by stop) and buses per hour by street, from public-records requests and the schedules (<a href="https://github.com/hudcostreets/njt/blob/main/ridership/README.md">about</a>). Also at <code>/data/&lt;name&gt;</code>, for other sites.</dd>
          <dt><code>wal/</code></dt><dd>Live feeds (<a href="https://gtfs.org/documentation/realtime/reference/">GTFS-realtime</a> protobuf): bus positions, trip updates, service alerts. Open one to see it as a table. Hours older than 3 days are one bundle each, <code>HH.tar.zst</code>, about 25&times; smaller, holding that hour&rsquo;s files byte for byte: <code>zstd -dc HH.tar.zst | tar --xattrs -xf -</code> unpacks one (<a href="https://github.com/hudcostreets/njt/blob/main/workers/lib/bundle.ts">format</a>).</dd>
          <dt><code>static/</code></dt><dd>Schedules (<a href="https://gtfs.org/documentation/schedule/reference/">GTFS</a> zips), one per version</dd>
          <dt><code>derived/</code></dt><dd>Built here: hourly <a href="https://parquet.apache.org/">Parquet</a> tables from <code>wal/</code> (each trip, each stop&rsquo;s predictions as they changed, and each alert; <a href="https://github.com/hudcostreets/njt/blob/main/specs/gtfs-archive.md#tables">columns</a>), the replay&rsquo;s bus tracks, and statewide schedule products and route shapes for each schedule version</dd>
          <dt><code>ticks/</code>, <code>heartbeat/</code>, <code>history/</code></dt><dd>The archiver&rsquo;s own records: what each minute fetched, that it ran, and hourly totals</dd>
        </dl>
      </div>
      <FileTree store={store} routeBase="/files" title="Files" viewers={VIEWERS} jsonRenderer={renderJsonTree} csvRenderer={CsvViewer} parquetRenderer={ParquetViewer} />
    </BrowserRouter>
  )
}
