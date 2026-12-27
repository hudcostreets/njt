import { describe, expect, it } from 'vitest'
import { parseCatalog } from 'tk-catalog'
import { CATALOG } from '../src/lib/catalog'
import { PAGE_SECTION_IDS } from '../src/lib/sections'

describe('CATALOG', () => {
  it('is a catalog peers accept whole: none skipped, none rejected, ids unique', () => {
    expect(parseCatalog(JSON.parse(JSON.stringify(CATALOG))).datasets.map(d => d.id)).toEqual(CATALOG.datasets.map(d => d.id))
  })

  it('names no dataset like a section of the page, since both are element ids there', () => {
    expect(CATALOG.datasets.map(d => d.id).filter(id => PAGE_SECTION_IDS.data.includes(id))).toEqual([])
  })
})
