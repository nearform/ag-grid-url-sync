import { describe, expect, it, vi } from 'vitest'
import { grouped, individual } from './codecs.js'
import type { FilterModel } from 'ag-grid-community'
import { InvalidURLError, URLSyncError } from './types.js'
import type { Codec } from './types.js'
import { parseUrlFilters, generateUrl } from './url.js'
import { readUrlFilters } from './url-parser.js'

const LONG_URL = '?f_name_contains=john'

// SAFETY: a test object that no factory made, to pin the TypeError
const FOREIGN_CODEC = {} as Codec

const MODEL: FilterModel = {
  name: { filterType: 'text', type: 'contains', filter: 'jo' },
  age: { filterType: 'number', type: 'greaterThan', filter: 30 }
}

describe('parseUrlFilters', () => {
  it('reads the default codec', () => {
    expect(parseUrlFilters('?f_name_contains=jo')).toEqual({
      name: { filterType: 'text', type: 'contains', filter: 'jo' }
    })
  })

  it('reads the prefix of an individual codec', () => {
    const options = { codec: individual({ prefix: 'x_' }) }

    expect(parseUrlFilters('?x_name_contains=jo', options)).toEqual({
      name: { filterType: 'text', type: 'contains', filter: 'jo' }
    })
    expect(parseUrlFilters('?f_name_contains=jo', options)).toEqual({})
  })

  it('round-trips a model with a grouped codec', () => {
    const options = { codec: grouped({ param: 'g', format: 'json' }) }
    const url = generateUrl('https://a.test/p', MODEL, options)

    expect(url).toContain('g=')
    expect(parseUrlFilters(url, options)).toEqual(MODEL)
  })

  it('sends an issue to onIssue with the source api', () => {
    const onIssue = vi.fn()

    expect(parseUrlFilters(LONG_URL, { maxValueLength: 3, onIssue })).toEqual(
      {}
    )
    expect(onIssue).toHaveBeenCalledTimes(1)
    expect(onIssue).toHaveBeenCalledWith({
      issue: expect.objectContaining({
        code: 'VALUE_TOO_LONG',
        column: 'name'
      }),
      source: 'api'
    })
  })

  it('uses columnTypes for the shared operations', () => {
    const text = parseUrlFilters('?f_zip_eq=01234', {
      columnTypes: c => (c === 'zip' ? 'text' : undefined)
    })

    const number = parseUrlFilters('?f_zip_eq=01234', {
      columnTypes: c => (c === 'zip' ? 'number' : undefined)
    })

    expect(text.zip).toMatchObject({ filterType: 'text', filter: '01234' })
    expect(number.zip).toMatchObject({ filterType: 'number', filter: 1234 })
  })

  it('throws an issue with throwOnError true', () => {
    expect(() =>
      parseUrlFilters(LONG_URL, { maxValueLength: 3, throwOnError: true })
    ).toThrow(expect.objectContaining({ code: 'VALUE_TOO_LONG' }))
    expect(() =>
      parseUrlFilters(LONG_URL, { maxValueLength: 3, throwOnError: true })
    ).toThrow(URLSyncError)
  })

  it('does not throw when the throwOnError function gives false', () => {
    expect(
      parseUrlFilters(LONG_URL, {
        maxValueLength: 3,
        throwOnError: i => i.code === 'INVALID_DATE'
      })
    ).toEqual({})
  })

  it('throws InvalidURLError for a host with no scheme', () => {
    expect(() => parseUrlFilters('example.com?f_a_eq=1')).toThrow(
      InvalidURLError
    )
    expect(() => parseUrlFilters('example.com?f_a_eq=1')).toThrow(
      expect.objectContaining({ code: 'INVALID_URL' })
    )
  })

  it('throws a TypeError for a codec that no factory made', () => {
    expect(() => parseUrlFilters('?a=1', { codec: FOREIGN_CODEC })).toThrow(
      new TypeError('codec must come from individual() or grouped()')
    )
  })

  it('treats a throwing onIssue like a throwing onParseError', () => {
    // reportIssue calls the handler with no try/catch, so the error of the
    // handler reaches the caller of the pure function.
    const boom = new Error('boom')

    const throwing = () => {
      throw boom
    }

    expect(() =>
      readUrlFilters(LONG_URL, { maxValueLength: 3, onParseError: throwing })
    ).toThrow(boom)
    expect(() =>
      parseUrlFilters(LONG_URL, { maxValueLength: 3, onIssue: throwing })
    ).toThrow(boom)
  })
})

describe('the value checks of json and base64 (#308)', () => {
  /** The URL of a model (or of a JSON array) in a grouped format */
  const groupedUrl = (
    format: 'json' | 'base64',
    model: FilterModel | number[]
  ): string => {
    const json = JSON.stringify(model)
    const value = format === 'json' ? json : btoa(json)

    return `?grid_filters=${encodeURIComponent(value)}`
  }

  /** The model and the issues that a URL gives */
  const read = (
    url: string,
    options: Parameters<typeof parseUrlFilters>[1]
  ) => {
    const issues: URLSyncError[] = []

    const model = parseUrlFilters(url, {
      ...options,
      onIssue: ({ issue }) => issues.push(issue)
    })

    return {
      model,
      issues: issues.map(({ code, column, severity }) => ({
        code,
        column,
        severity
      }))
    }
  }

  // The same filter in an individual URL and in a grouped model
  const BAD_VALUES = [
    {
      label: 'a number range in the wrong order',
      param: 'f_age_range=50,20',
      column: 'age',
      model: { filterType: 'number', type: 'inRange', filter: 50, filterTo: 20 }
    },
    {
      label: 'a number value that is not a number',
      param: 'f_age_eq=abc',
      column: 'age',
      model: { filterType: 'number', type: 'equals', filter: 'abc' }
    },
    {
      label: 'a number value that would be rounded',
      param: 'f_age_gt=12345678901234567890',
      column: 'age',
      model: {
        filterType: 'number',
        type: 'greaterThan',
        filter: '12345678901234567890'
      }
    },
    {
      label: 'a date that does not exist',
      param: 'f_created_after=2024-02-30',
      column: 'created',
      model: {
        filterType: 'date',
        type: 'greaterThan',
        dateFrom: '2024-02-30'
      }
    },
    {
      label: 'a date value that is not a date',
      param: 'f_created_eq=hello',
      column: 'created',
      model: { filterType: 'date', type: 'equals', dateFrom: 'hello' }
    },
    {
      label: 'a date range in the wrong order',
      param: 'f_created_daterange=2024-12-01,2024-01-01',
      column: 'created',
      model: {
        filterType: 'date',
        type: 'inRange',
        dateFrom: '2024-12-01',
        dateTo: '2024-01-01'
      }
    },
    {
      label: 'a 0.5 date filter with a date that does not exist',
      param: 'f_created_eq=2024-02-30',
      column: 'created',
      model: { filterType: 'date', type: 'eq', filter: '2024-02-30' }
    }
  ] as const

  const columnTypes = (column: string) =>
    column === 'age' ? ('number' as const) : ('date' as const)

  const KEPT: FilterModel = {
    name: { filterType: 'text', type: 'contains', filter: 'jo' }
  }

  describe.each(['json', 'base64'] as const)('%s', format => {
    it.each(BAD_VALUES)(
      'drops $label with the issue that individual() gives',
      ({ param, column, model }) => {
        const individualRead = read(`?${param}`, { columnTypes })

        const groupedRead = read(
          groupedUrl(format, { ...KEPT, [column]: model }),
          { codec: grouped({ format }) }
        )

        expect(individualRead.model).toEqual({})
        expect(individualRead.issues).toHaveLength(1)
        expect(groupedRead.model).toEqual(KEPT)
        expect(groupedRead.issues).toEqual(individualRead.issues)
      }
    )

    it.each([
      [
        'a number range in order',
        { filterType: 'number', type: 'inRange', filter: 20, filterTo: 50 }
      ],
      [
        'a number value as text',
        { filterType: 'number', type: 'equals', filter: '42' }
      ],
      [
        'a date with a midnight time',
        {
          filterType: 'date',
          type: 'greaterThan',
          dateFrom: '2024-02-29 00:00:00',
          dateTo: null
        }
      ],
      [
        'a number filter that the user is still editing',
        { filterType: 'number', type: 'equals', filter: null }
      ],
      [
        'a blank number filter',
        { filterType: 'number', type: 'blank', filter: null }
      ],
      [
        'combined conditions with a bad value',
        {
          filterType: 'number',
          operator: 'AND',
          conditions: [
            { filterType: 'number', type: 'inRange', filter: 50, filterTo: 20 }
          ]
        }
      ],
      [
        'a filter option of its own with a bad value',
        { filterType: 'date', type: 'lastWeek', dateFrom: '2024-02-30' }
      ],
      ['a set filter', { filterType: 'set', values: ['2024-02-30'] }],
      [
        'a custom filter',
        { filterType: 'custom', type: 'inRange', filter: 50, filterTo: 20 }
      ],
      [
        'a custom filter with conditions of its own',
        {
          filterType: 'custom',
          operator: 'AND',
          conditions: [{ filterType: 'date', type: 'equals', dateFrom: {} }]
        }
      ],
      [
        'combined conditions with a filter option of its own',
        {
          filterType: 'text',
          operator: 'AND',
          conditions: [{ filterType: 'text', type: 'mine', filter: { a: 1 } }]
        }
      ],
      [
        'a date filter option of its own with no date',
        { filterType: 'date', type: 'mine', dateFrom: null, dateTo: null }
      ],
      [
        'a multi filter',
        {
          filterType: 'multi',
          filterModels: [
            { filterType: 'date', type: 'equals', dateFrom: '2024-01-01' },
            { filterType: 'set', values: ['a', null] },
            { filterType: 'custom', dateFrom: {} },
            null
          ]
        }
      ],
      [
        'a custom filter with conditions that are not a list',
        { filterType: 'custom', operator: 'AND', conditions: { a: 1 } }
      ],
      [
        'a text filter with a field of its own (#282 review)',
        {
          filterType: 'text',
          type: 'contains',
          filter: 'a',
          caseSensitive: true
        }
      ],
      [
        'a number filter with a field of its own (#282 review)',
        { filterType: 'number', type: 'greaterThan', filter: 5, unit: 'kg' }
      ],
      [
        'a date filter with a field of its own (#282 review)',
        { filterType: 'date', type: 'blank', filter: '', note: 'x' }
      ],
      [
        'a 0.5 operation name with a field of its own (#282 review)',
        { filterType: 'text', type: 'eq', filter: 'a', caseSensitive: true }
      ],
      [
        'a text filter with a filterTo of its own (#373 review)',
        {
          filterType: 'text',
          type: 'contains',
          filter: 'a',
          filterTo: { custom: true }
        }
      ],
      [
        'a number filter with a filterTo that it does not use (#373 review)',
        {
          filterType: 'number',
          type: 'equals',
          filter: 1,
          filterTo: { custom: true }
        }
      ]
    ])('keeps %s as it is, with no issue', (_label, model) => {
      expect(
        read(groupedUrl(format, { a: model }), {
          codec: grouped({ format })
        })
      ).toEqual({ model: { a: model }, issues: [] })
    })

    // No individual URL can hold such a value. AG Grid throws for a date
    // that is not a string (#282 review).
    it.each([
      [
        'an object as a number',
        { filterType: 'number', type: 'equals', filter: {} },
        'INVALID_NUMBER'
      ],
      [
        'a boolean as a number',
        { filterType: 'number', type: 'equals', filter: true },
        'INVALID_NUMBER'
      ],
      [
        'an array as the end of a number range',
        { filterType: 'number', type: 'inRange', filter: 1, filterTo: [] },
        'INVALID_NUMBER'
      ],
      [
        'an object as a date',
        { filterType: 'date', type: 'equals', dateFrom: {} },
        'INVALID_DATE'
      ],
      [
        'a number as a date',
        { filterType: 'date', type: 'equals', dateFrom: 5 },
        'INVALID_DATE'
      ],
      [
        'an object as the end of a date range',
        {
          filterType: 'date',
          type: 'inRange',
          dateFrom: '2024-01-01',
          dateTo: {}
        },
        'INVALID_DATE'
      ],
      [
        'an object as the date of a blank filter',
        { filterType: 'date', type: 'blank', dateFrom: {} },
        'INVALID_DATE'
      ],
      [
        'an object as a text',
        { filterType: 'text', type: 'contains', filter: {} },
        'INVALID_PARAM'
      ],
      [
        'a boolean as a text',
        { filterType: 'text', type: 'contains', filter: true },
        'INVALID_PARAM'
      ],
      // AG Grid throws on each later filter change for these dates
      [
        'an object as the date of a condition',
        {
          filterType: 'date',
          operator: 'AND',
          conditions: [
            { filterType: 'date', type: 'greaterThan', dateFrom: '2024-01-01' },
            { filterType: 'date', type: 'equals', dateFrom: {} }
          ]
        },
        'INVALID_DATE'
      ],
      [
        'an object as the date of a condition with no filterType',
        {
          filterType: 'date',
          operator: 'AND',
          conditions: [{ type: 'equals', dateFrom: {} }]
        },
        'INVALID_DATE'
      ],
      [
        'a number as the date of condition2',
        {
          filterType: 'date',
          operator: 'OR',
          condition1: { filterType: 'date', type: 'blank' },
          condition2: { filterType: 'date', type: 'equals', dateFrom: 5 }
        },
        'INVALID_DATE'
      ],
      [
        'an object as the number of a condition',
        {
          filterType: 'number',
          operator: 'AND',
          conditions: [{ filterType: 'number', type: 'equals', filter: {} }]
        },
        'INVALID_NUMBER'
      ],
      [
        'a boolean as the text of a condition',
        {
          filterType: 'text',
          operator: 'AND',
          conditions: [{ filterType: 'text', type: 'contains', filter: true }]
        },
        'INVALID_PARAM'
      ],
      [
        'an object as the date of a filter option of its own',
        { filterType: 'date', type: 'mine', dateFrom: {} },
        'INVALID_DATE'
      ],
      [
        'an object as the date of a condition with a filter option of its own',
        {
          filterType: 'date',
          operator: 'AND',
          conditions: [{ filterType: 'date', type: 'mine', dateFrom: {} }]
        },
        'INVALID_DATE'
      ],
      [
        'an object as the date in a multi filter',
        {
          filterType: 'multi',
          filterModels: [
            null,
            { filterType: 'date', type: 'equals', dateFrom: {} }
          ]
        },
        'INVALID_DATE'
      ],
      [
        'an object as the date of a condition in a multi filter',
        {
          filterType: 'multi',
          filterModels: [
            {
              filterType: 'date',
              operator: 'AND',
              conditions: [{ filterType: 'date', type: 'equals', dateFrom: {} }]
            }
          ]
        },
        'INVALID_DATE'
      ],
      [
        'conditions that are not a list',
        { filterType: 'number', operator: 'AND', conditions: {} },
        'INVALID_NUMBER'
      ],
      [
        'a null condition',
        {
          filterType: 'text',
          operator: 'AND',
          conditions: [
            { filterType: 'text', type: 'contains', filter: 'a' },
            null
          ]
        },
        'INVALID_PARAM'
      ],
      [
        'null conditions',
        { filterType: 'text', operator: 'OR', conditions: null },
        'INVALID_PARAM'
      ],
      [
        'null conditions in a multi filter',
        {
          filterType: 'multi',
          filterModels: [
            { filterType: 'date', operator: 'AND', conditions: null }
          ]
        },
        'INVALID_DATE'
      ],
      [
        'null filter models in a multi filter',
        { filterType: 'multi', filterModels: null },
        'INVALID_PARAM'
      ],
      [
        'filter models that are not a list in a multi filter',
        { filterType: 'multi', filterModels: {} },
        'INVALID_PARAM'
      ],
      [
        'a filter model that is not an object in a multi filter',
        { filterType: 'multi', filterModels: [null, 'bad'] },
        'INVALID_PARAM'
      ],
      [
        'a null condition in a multi filter',
        {
          filterType: 'multi',
          filterModels: [
            { filterType: 'date', operator: 'AND', conditions: [null] }
          ]
        },
        'INVALID_DATE'
      ]
    ])('drops a column with %s (#282 review)', (_label, model, code) => {
      expect(
        read(groupedUrl(format, { ...KEPT, a: model }), {
          codec: grouped({ format })
        })
      ).toEqual({
        model: KEPT,
        issues: [{ code, column: 'a', severity: 'warning' }]
      })
    })

    it('reads a JSON array as no filter, with INVALID_GROUPED', () => {
      const { model, issues } = read(groupedUrl(format, [1, 2]), {
        codec: grouped({ format })
      })

      expect(model).toEqual({})
      expect(issues).toEqual([
        { code: 'INVALID_GROUPED', column: undefined, severity: 'warning' }
      ])
    })
  })
})

describe('generateUrl', () => {
  it('writes the default codec', () => {
    expect(generateUrl('https://a.test/p', MODEL)).toBe(
      'https://a.test/p?f_name_contains=jo&f_age_gt=30'
    )
  })

  it('removes the 0.5 individual params for a grouped codec', () => {
    expect(
      generateUrl(
        'https://a.test/p?f_name_contains=x&tab=1',
        {},
        { codec: grouped() }
      )
    ).toBe('https://a.test/p?tab=1')
  })

  it('removes the grouped param for an individual codec', () => {
    const url = generateUrl('https://a.test/p?grid_filters=abc&tab=1', MODEL, {
      codec: individual()
    })

    expect(url).toContain('tab=1')
    expect(url).toContain('f_name_contains=jo')
    expect(url).not.toContain('grid_filters')
  })

  it('sends an issue to onIssue with the source api', () => {
    const onIssue = vi.fn()

    const model: FilterModel = {
      tags: { filterType: 'set', values: ['a'] }
    }

    expect(generateUrl('https://a.test/p', model, { onIssue })).toBe(
      'https://a.test/p'
    )
    expect(onIssue).toHaveBeenCalledTimes(1)
    expect(onIssue).toHaveBeenCalledWith({
      issue: expect.objectContaining({
        code: 'UNSUPPORTED_FILTER',
        column: 'tags'
      }),
      source: 'api'
    })
  })

  it('throws an issue with throwOnError true', () => {
    expect(() =>
      generateUrl(
        'https://a.test/',
        { name: { filterType: 'text', type: 'contains', filter: 'john' } },
        { maxValueLength: 3, throwOnError: true }
      )
    ).toThrow(URLSyncError)
  })

  it('throws a TypeError for a codec that no factory made', () => {
    expect(() =>
      generateUrl('https://a.test/', {}, { codec: FOREIGN_CODEC })
    ).toThrow(new TypeError('codec must come from individual() or grouped()'))
  })
})
