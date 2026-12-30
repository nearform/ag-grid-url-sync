import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { FilterModel, GridApi } from 'ag-grid-community'
import { createGridUrlSync } from './grid-url-sync.js'
import { grouped } from './codecs.js'
import type { GridUrlSync, IssueEvent } from './types.js'
import { createViewStore } from './view-storage.js'
import { createRealGrid, useRealLocation } from '../test-helpers.js'

// A real AG Grid that throws: on a read (#374), and on a write of a model
// that it cannot apply (#376)

const nameHas = (filter: string) => ({
  name: { filterType: 'text', type: 'contains', filter }
})

/** AG Grid's date filter throws for this one, and keeps the model */
const BAD_DATE = { born: { type: 'equals', dateFrom: {} } }

const CODEC = grouped({ format: 'json' })

/** AG Grid sends filterChanged one tick after setFilterModel */
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve))

const linkOf = (model: FilterModel): string =>
  `/?grid_filters=${encodeURIComponent(JSON.stringify(model))}`

/** The model text in the address bar, as the grouped codec writes it */
const linkedText = (): string =>
  new URLSearchParams(window.location.search).get('grid_filters') ?? 'null'

const BAD_LINK = linkOf({ ...BAD_DATE, ...nameHas('jane') })

function gridWithDate(filterModel?: FilterModel): GridApi {
  return createRealGrid({
    columnDefs: [
      { field: 'name', filter: 'agTextColumnFilter' },
      {
        field: 'born',
        filter: 'agDateColumnFilter',
        cellDataType: 'dateString'
      }
    ],
    rowData: [
      { name: 'john', born: '2024-01-01' },
      { name: 'jane', born: '2024-02-01' }
    ],
    ...(filterModel && { initialState: { filter: { filterModel } } })
  })
}

/** Sends a filterChanged while each read of the grid throws */
async function changeWithFailedRead(api: GridApi): Promise<void> {
  const read = vi.spyOn(api, 'getFilterModel').mockImplementation(() => {
    throw new Error('Read failed')
  })

  api.onFilterChanged()
  await settle()
  read.mockRestore()
}

function codesOf(onIssue: ReturnType<typeof vi.fn>): string[] {
  return onIssue.mock.calls.map(([event]) => event.issue.code)
}

const activeViewId = (sync: GridUrlSync): string | null =>
  sync.getSnapshot().activeViewId

let onIssue: ReturnType<typeof vi.fn<(event: IssueEvent) => void>>

beforeEach(() => {
  useRealLocation('/')
  window.localStorage.clear()
  onIssue = vi.fn<(event: IssueEvent) => void>()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('createGridUrlSync: a failed grid read (#374)', () => {
  it('keeps the filters in the snapshot and in the address bar', async () => {
    const api = createRealGrid()
    const sync = createGridUrlSync({ api, onIssue, history: 'push' })
    api.setFilterModel(nameHas('jo'))
    await settle()
    const before = sync.getSnapshot()
    const { href } = window.location
    const { length } = window.history

    await changeWithFailedRead(api)

    expect(codesOf(onIssue)).toEqual(['GRID_ERROR'])
    expect(before.hasFilters).toBe(true)
    expect(sync.getSnapshot()).toMatchObject({
      hasFilters: true,
      url: before.url
    })
    expect(window.location.href).toBe(href)
    expect(window.history.length).toBe(length)
  })

  it('keeps the active view', async () => {
    const store = createViewStore('t')
    const view = store.saveView('A', { filterModel: nameHas('jo') })
    const api = createRealGrid()
    const sync = createGridUrlSync({ api, onIssue, views: store })
    sync.loadView(view.id)
    await settle()

    await changeWithFailedRead(api)

    expect(codesOf(onIssue)).toEqual(['GRID_ERROR'])
    expect(activeViewId(sync)).toBe(view.id)
    expect(store.getActiveViewId()).toBe(view.id)
  })

  it('the next good read gives the new filters', async () => {
    const api = createRealGrid()
    const sync = createGridUrlSync({ api, onIssue, history: 'replace' })
    api.setFilterModel(nameHas('jo'))
    await settle()

    await changeWithFailedRead(api)
    api.setFilterModel(nameHas('jane'))
    await settle()

    expect(window.location.search).toBe('?f_name_contains=jane')
    expect(sync.getSnapshot().url).toContain('f_name_contains=jane')

    api.setFilterModel(null)
    await settle()

    expect(window.location.search).toBe('')
    expect(sync.getSnapshot().hasFilters).toBe(false)
  })
})

describe('createGridUrlSync: a model that AG Grid cannot apply (#376)', () => {
  it('applyUrl keeps the filters from before, and filtering still works', async () => {
    const api = gridWithDate()

    const sync = createGridUrlSync({
      api,
      onIssue,
      codec: CODEC,
      history: 'push'
    })

    api.setFilterModel(nameHas('john'))
    await settle()
    const { href } = window.location
    const { length } = window.history

    sync.applyUrl(new URL(BAD_LINK, window.location.href).href)
    await settle()

    expect(codesOf(onIssue)).toEqual(['GRID_ERROR'])
    expect(api.getFilterModel()).toEqual(nameHas('john'))
    expect(api.getDisplayedRowCount()).toBe(1)
    expect(sync.getSnapshot()).toMatchObject({ hasFilters: true, url: href })
    expect(window.location.href).toBe(href)
    expect(window.history.length).toBe(length)

    expect(() => api.onFilterChanged()).not.toThrow()

    api.setFilterModel(nameHas('jane'))
    await settle()

    expect(api.getDisplayedRowCount()).toBe(1)
    expect(JSON.parse(linkedText())).toEqual(nameHas('jane'))
    expect(window.history.length).toBe(length + 1)
  })

  it.each([
    ['applyFilters', (sync: GridUrlSync) => sync.applyFilters(BAD_DATE)],
    [
      'loadView',
      (sync: GridUrlSync, badId: string) => {
        sync.loadView(badId)
      }
    ]
  ])('%s keeps the filters and the active view', async (_name, write) => {
    const store = createViewStore('t')
    // The last saved view is the active one, so the good view comes last
    const bad = store.saveView('Bad', { filterModel: BAD_DATE })
    const good = store.saveView('Good', { filterModel: nameHas('john') })
    const api = gridWithDate()
    const sync = createGridUrlSync({ api, onIssue, views: store })
    sync.loadView(good.id)
    await settle()

    write(sync, bad.id)
    await settle()

    expect(codesOf(onIssue)).toEqual(['GRID_ERROR'])
    expect(api.getFilterModel()).toEqual(nameHas('john'))
    expect(activeViewId(sync)).toBe(good.id)
    expect(() => api.onFilterChanged()).not.toThrow()
  })

  it.each([
    ['no filters', undefined, 2],
    ['its own filters', nameHas('john'), 1]
  ])(
    'a link on load writes no history on a grid with %s',
    async (_name, initial, rows) => {
      window.history.replaceState(null, '', BAD_LINK)
      const push = vi.spyOn(window.history, 'pushState')
      const replace = vi.spyOn(window.history, 'replaceState')
      const api = gridWithDate(initial)
      createGridUrlSync({ api, onIssue, codec: CODEC, history: 'push' })
      await settle()

      expect(codesOf(onIssue)).toEqual(['GRID_ERROR'])
      expect(api.getFilterModel()).toEqual(initial ?? {})
      expect(api.getDisplayedRowCount()).toBe(rows)
      expect(push).not.toHaveBeenCalled()
      expect(replace).not.toHaveBeenCalled()

      api.setFilterModel(nameHas('jane'))
      await settle()

      expect(push).toHaveBeenCalledOnce()
      expect(JSON.parse(linkedText())).toEqual(nameHas('jane'))
    }
  )

  // A new entry here would send the user forward on each Back
  it('Back to a bad link adds no history entry', async () => {
    window.history.replaceState(null, '', BAD_LINK)
    const badHref = window.location.href
    const api = gridWithDate()
    createGridUrlSync({
      api,
      onIssue,
      codec: CODEC,
      history: 'push',
      popstate: true
    })
    await settle()
    api.setFilterModel(nameHas('jane'))
    await settle()
    const push = vi.spyOn(window.history, 'pushState')

    const popped = new Promise(resolve => {
      window.addEventListener('popstate', resolve, { once: true })
    })

    window.history.back()
    await popped
    await settle()

    expect(window.location.href).toBe(badHref)
    expect(push).not.toHaveBeenCalled()
    expect(api.getFilterModel()).toEqual(nameHas('jane'))
  })
})
