import { lazy, Suspense } from 'react'
import { HotkeysProvider, LookupModal, Omnibar, SequenceModal, ShortcutsModal, SpeedDial, type SpeedDialAction } from 'use-kbd'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PlotlyProvider } from 'pltly/react'
import 'use-kbd/styles.css'
import { AnchorTooltip, TitleTooltip } from 'tk-tooltip'
import 'tk-tooltip/style.css'
import 'tk-toggle/style.css'
import { SectionSpy } from './components/SectionSpy'
import { SiteActions, SiteFooter, SiteHeader } from './components/SiteNav'
import { pageOf } from './lib/pages'
import 'tk-catalog/style.css'
import './App.scss'

const page = pageOf(location.pathname)
const PageBody = {
  map: lazy(() => import('./pages/MapPage')),
  routes: lazy(() => import('./pages/RoutesPage')),
  replay: lazy(() => import('./pages/ReplayPage')),
  data: lazy(() => import('./pages/DataPage')),
  files: lazy(() => import('./pages/FilesPage')),
  health: lazy(() => import('./pages/HealthPage')),
  brt: lazy(() => import('./pages/BrtPage')),
}[page]

const queryClient = new QueryClient()

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" style={{ width: '1em', height: '1em' }}><path d={d} /></svg>
)
const sdActions: SpeedDialAction[] = [
  {
    key: 'github',
    label: 'GitHub',
    icon: <Icon d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.7 5.4-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />,
    href: 'https://github.com/hudcostreets/njt',
  },
  {
    key: 'theme',
    label: 'Cycle theme (Shift+T)',
    icon: <Icon d="M12 3a9 9 0 109 9c0-.46-.04-.92-.1-1.36a5.389 5.389 0 01-4.4 2.26 5.403 5.403 0 01-3.14-9.8c-.44-.06-.9-.1-1.36-.1z" />,
    // The registered keyboard action
    onClick: () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'T', shiftKey: true, bubbles: true })),
  },
]

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <PlotlyProvider loader={() => import('plotly.js/lib/index-basic.js').then(m => m.default ?? m)} deferAutoMargin>
        <HotkeysProvider config={{ storageKey: 'njt-data' }}>
          <SiteActions page={page} />
          {page !== 'files' && <SectionSpy page={page} />}
          <div className="app">
            <SiteHeader page={page} />
            <main className={`page-${page}`}>
              <Suspense fallback={<p className="loading" role="status">Loading…</p>}><PageBody /></Suspense>
            </main>
            <SiteFooter page={page} />
          </div>
          <Omnibar />
          <SequenceModal />
          <ShortcutsModal editable TooltipComponent={TitleTooltip} />
          <LookupModal />
          <SpeedDial actions={sdActions} chevronMode="badge" TooltipRenderer={AnchorTooltip} />
        </HotkeysProvider>
      </PlotlyProvider>
    </QueryClientProvider>
  )
}
