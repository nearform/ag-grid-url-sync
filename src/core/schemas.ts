// Schemas for the untrusted input that the library reads (#250).
//
// Filters come from three places that the library does not control: the URL
// (JSON and base64 grouped values), browser storage (saved views), and the
// AG Grid filter model. Each is parsed here, at the boundary, so the rest of
// the code works with typed values instead of checking types with `typeof`.
//
// The operation lists come from the operator table (`operators.ts`), so a new
// operation is accepted here without a change to this file.
import * as v from 'valibot'
import {
  TEXT_FILTER_OPERATIONS,
  NUMBER_FILTER_OPERATIONS,
  DATE_FILTER_OPERATIONS
} from './types.js'

/** Any JSON object (arrays included, the same as `typeof x === 'object'`) */
export const JsonObjectSchema = v.record(v.string(), v.unknown())

// ----------------------------------------------------------------------------
// Filter state from the URL
// ----------------------------------------------------------------------------

const TextFilterSchema = v.object({
  filterType: v.literal('text'),
  type: v.picklist(TEXT_FILTER_OPERATIONS),
  filter: v.string()
})

const NumberFilterSchema = v.object({
  filterType: v.literal('number'),
  type: v.picklist(NUMBER_FILTER_OPERATIONS),
  filter: v.number(),
  filterTo: v.exactOptional(v.number())
})

const DateFilterSchema = v.object({
  filterType: v.literal('date'),
  type: v.picklist(DATE_FILTER_OPERATIONS),
  filter: v.string(),
  filterTo: v.exactOptional(v.string())
})

/** One column filter in the library's own format */
export const ColumnFilterSchema = v.variant('filterType', [
  TextFilterSchema,
  NumberFilterSchema,
  DateFilterSchema
])

// ----------------------------------------------------------------------------
// Saved views from browser storage
// ----------------------------------------------------------------------------

/**
 * The state that a view store's saveView takes. The filterModel key must be
 * there: a filter model in the 0.5 form, saveView(name, model), has no such
 * key. The value can be null or undefined, as AG Grid's getFilterModel gives.
 */
export const ViewStateSchema = v.object({
  filterModel: v.union([JsonObjectSchema, v.null(), v.undefined()])
})

/** One saved view. A view that does not match is dropped, not repaired. */
export const GridViewSchema = v.object({
  id: v.string(),
  name: v.string(),
  updatedAt: v.number(),
  filterModel: JsonObjectSchema
})

/**
 * The stored blob. Reads must never fail: a `views` value that is not a list
 * reads as no views, and an `activeId` that is not a string reads as none.
 */
export const StoredViewsSchema = v.looseObject({
  views: v.fallback(v.array(v.unknown()), []),
  activeId: v.fallback(v.nullable(v.string()), null)
})

// ----------------------------------------------------------------------------
// The AG Grid filter model
// ----------------------------------------------------------------------------

// AG Grid leaves fields out or sets them to null while a filter is being
// edited, and other filter types (set, multi) have other fields. A field with
// an unexpected value reads as missing, so one odd field does not drop the
// column; a filter type that the library does not support is skipped.

const agGridOperation = v.fallback(v.optional(v.string()), undefined)

const filterValue = v.optional(v.union([v.string(), v.number(), v.null()]))

const dateValue = v.optional(v.nullable(v.string()))

const agGridValue = v.fallback(filterValue, undefined)

const agGridDate = v.fallback(dateValue, undefined)

/** One column of the AG Grid filter model that the library can read */
export const AgGridFilterSchema = v.variant('filterType', [
  v.looseObject({
    filterType: v.literal('text'),
    type: agGridOperation,
    filter: agGridValue
  }),
  v.looseObject({
    filterType: v.literal('number'),
    type: agGridOperation,
    filter: agGridValue,
    // A string that AG Grid kept from the input box is read with readNumber
    filterTo: agGridValue
  }),
  v.looseObject({
    filterType: v.literal('date'),
    type: agGridOperation,
    filter: agGridValue,
    dateFrom: agGridDate,
    dateTo: agGridDate
  })
])

// ----------------------------------------------------------------------------
// One column of any AG Grid filter model (#225)
// ----------------------------------------------------------------------------

/**
 * The model of one column: a JSON object that is not an array. AG Grid types
 * it as `any`. Only the keys that the library reads are named. Checked with
 * `v.is`, so the value is kept as it is (a parse would drop a `__proto__` key).
 */
const ColumnModelSchema = v.looseObject({
  filterType: v.optional(v.unknown()),
  type: v.optional(v.unknown()),
  filter: v.optional(v.unknown()),
  dateFrom: v.optional(v.unknown()),
  dateTo: v.optional(v.unknown()),
  filterTo: v.optional(v.unknown()),
  values: v.optional(v.unknown()),
  conditions: v.optional(v.unknown()),
  condition1: v.optional(v.unknown()),
  condition2: v.optional(v.unknown()),
  filterModels: v.optional(v.unknown())
})

/** The model of one column, as the library reads it */
export type ColumnModel = v.InferOutput<typeof ColumnModelSchema>

/** Whether a value is the model of one column (a JSON object) */
export function isColumnModel(value: unknown): value is ColumnModel {
  // Before the schema: an object schema takes an array's entries as keys
  return !Array.isArray(value) && v.is(ColumnModelSchema, value)
}

/** The filter type of a column model, when it is a string */
export function filterTypeOf(model: ColumnModel): string | undefined {
  return v.is(v.string(), model.filterType) ? model.filterType : undefined
}

/**
 * The combined conditions of a column model, or an empty list. AG Grid 31
 * also takes the older form, `condition1` and `condition2`.
 */
export function conditionsOf(model: ColumnModel): ColumnModel[] {
  const list = Array.isArray(model.conditions) ? model.conditions : []

  return [...list, model.condition1, model.condition2].filter(isColumnModel)
}

/**
 * Whether the values of a text, number or date filter are of a kind that AG
 * Grid gives: a string, a number, or nothing. A date is a string or nothing.
 * AgGridFilterSchema reads any other value as missing, but AG Grid does not:
 * it throws for a date that is not a string (#282 review). Only `inRange`
 * uses `filterTo`, so for another operation it can be any value (#373 review).
 */
export function hasFilterValues(model: ColumnModel): boolean {
  return model.filterType === 'date'
    ? v.is(dateValue, model.dateFrom) && v.is(dateValue, model.dateTo)
    : v.is(filterValue, model.filter) &&
        (model.type !== 'inRange' || v.is(filterValue, model.filterTo))
}
