import { BrowserRouter } from 'react-router-dom'
import { FileTree, type ViewerEntry } from '@rdub/file-tree/react'
import { renderJsonTree } from '@rdub/file-tree/renderers/json'
import { HttpStore } from '@rdub/file-tree/stores/http'

// Served by the `njt-www` Worker from the R2 bucket `njt` (`worker/index.ts`)
const store = HttpStore('/api/files', { describe: 'r2://njt/' })

const VIEWERS: readonly ViewerEntry<never>[] = [
  { id: 'gtfs-rt', match: ({ ext }) => ext === 'pb', load: () => import('../components/GtfsRtViewer') },
]

export default function FilesPage() {
  return (
    <BrowserRouter>
      <div className="files-intro">
        <h1>Raw data</h1>
        <p>Exactly what NJ TRANSIT&rsquo;s bus feeds returned since December 19, 2026, unmodified. Dates and times in file names are UTC.</p>
        <dl>
          <dt><code>wal/</code></dt><dd>Live feeds (<a href="https://gtfs.org/documentation/realtime/reference/">GTFS-realtime</a> protobuf): bus positions, trip updates, service alerts. Open one to see it as a table.</dd>
          <dt><code>static/</code></dt><dd>Schedules (<a href="https://gtfs.org/documentation/schedule/reference/">GTFS</a> zips), one per version</dd>
          <dt><code>derived/</code></dt><dd>Hourly <a href="https://parquet.apache.org/">Parquet</a> tables built from <code>wal/</code>: each trip, each stop&rsquo;s predictions as they changed, and each alert (<a href="https://github.com/hudcostreets/njt/blob/main/specs/gtfs-archive.md#tables">columns</a>)</dd>
          <dt><code>ticks/</code>, <code>heartbeat/</code>, <code>history/</code></dt><dd>The archiver&rsquo;s own records: what each minute fetched, that it ran, and hourly totals</dd>
        </dl>
      </div>
      <FileTree store={store} routeBase="/files" title="Files" viewers={VIEWERS} jsonRenderer={renderJsonTree} />
    </BrowserRouter>
  )
}
