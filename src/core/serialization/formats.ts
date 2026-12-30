import * as v from 'valibot'
import type { FilterModel } from 'ag-grid-community'
import type {
  AGGridFilter,
  SerializationFormat,
  FormatSerializer,
  AGGridUrlSyncConfig,
  ResolvedOptions,
  URLSyncError
} from '../types.js'
import { InvalidFilterError, InvalidSerializationError } from '../types.js'
import {
  checkFilterValues,
  parseIndividualParams,
  serializeFilters
} from '../individual-params.js'
import { validateFilterValue } from '../validation.js'
import { DEFAULT_CONFIG, resolveOptions } from '../options.js'
import { reportIssue, rethrowIfThrown, toIssue } from '../issues.js'
import { ColumnFilterSchema, JsonObjectSchema } from '../schemas.js'
import { convertToAGGridFilter, fromGridModel } from '../grid-integration.js'
import type { ColumnModel } from '../schemas.js'
import {
  conditionsOf,
  filterTypeOf,
  hasFilterValues,
  isColumnModel
} from '../schemas.js'
import {
  columnTexts,
  heldColumns,
  isSimpleKind,
  modelToState,
  SIMPLE_TYPES,
  stateToModel
} from '../model-form.js'
import { stableJson } from '../stable-json.js'
import { toError } from '../to-error.js'

/**
 * Returns a copy of the model with each column that has a text value over
 * `maxValueLength` removed, also in its conditions or its multi filter's
 * models. Each dropped column is reported through `config.onParseError`,
 * wrapped in `InvalidSerializationError(format, cause)` like the grouped
 * querystring format (#213, #207, #225).
 */
function dropOverLengthTextValues(
  model: FilterModel,
  config: AGGridUrlSyncConfig | undefined,
  format: SerializationFormat
): FilterModel {
  const cfg = resolveOptions(config)

  const kept = Object.entries(model).filter(([column, entry]) => {
    try {
      for (const text of columnTexts(entry)) validateFilterValue(text, cfg)

      return true
    } catch (error) {
      const issue = toIssue(error, 'VALUE_TOO_LONG', column)
      reportIssue(cfg, new InvalidSerializationError(format, issue))

      return false
    }
  })

  // Own keys, so a column named `__proto__` stays a column (see
  // parseAndValidateJson)
  return Object.fromEntries(kept)
}

/**
 * The issue for a built-in filter with a value of a kind that no filter has,
 * for example an object as a number. The read of a grid model takes such a
 * value as missing, so the individual codec has no issue for it (#282
 * review).
 */
function valueKindIssue(column: string, model: ColumnModel): URLSyncError {
  const filterType = filterTypeOf(model)

  return new InvalidFilterError(
    `The ${filterType} filter has a value of the wrong kind (column '${column}')`,
    undefined,
    {
      code:
        filterType === 'number'
          ? 'INVALID_NUMBER'
          : filterType === 'date'
            ? 'INVALID_DATE'
            : 'INVALID_PARAM',
      column
    }
  )
}

/**
 * The part of a built-in filter that has a value of the wrong kind, or
 * undefined: the model, one of its conditions, or a model in a multi filter.
 * AG Grid throws for a date that is not a string and for conditions that are
 * not a list of objects, and then on each later filter change of any column
 * (#282 review). So a date is checked for each operation. A text or number
 * with a filter option of its own is not checked.
 */
function wrongKind(model: ColumnModel): ColumnModel | undefined {
  const { filterType, conditions = [], filterModels = [] } = model

  if (filterType === 'multi') {
    if (!Array.isArray(filterModels)) return model

    // Null is a filter of the multi filter that is not active
    const active = filterModels.filter(item => item !== null)

    return active.every(isColumnModel) ? firstWrongKind(active) : model
  }

  if (!SIMPLE_TYPES.has(filterType)) return undefined

  const isChecked = filterType === 'date' || isSimpleKind(model)

  if (
    (isChecked && !hasFilterValues(model)) ||
    !Array.isArray(conditions) ||
    !conditions.every(isColumnModel)
  ) {
    return model
  }

  // The conditions have the type of their filter
  return firstWrongKind(
    conditionsOf(model).map(item => ({ ...item, filterType }))
  )
}

function firstWrongKind(models: ColumnModel[]): ColumnModel | undefined {
  return models.map(wrongKind).find(isColumnModel)
}

/**
 * The issue that the individual codec gives for the values of a column
 * model, or undefined when it takes them. The model is read as the
 * individual codec reads a grid model, and then its values get the checks
 * of a URL param (#308).
 */
function valueIssue(
  column: string,
  model: ColumnModel,
  options: ResolvedOptions
): URLSyncError | undefined {
  const wrong = wrongKind(model)

  if (wrong) return valueKindIssue(column, wrong)

  // The other checks are for one condition only
  if (!isSimpleKind(model)) return undefined

  try {
    // The read throws its issue, so the caller can report it in its own form
    const state = fromGridModel(Object.fromEntries([[column, model]]), {
      ...options,
      throwOnError: true
    })

    for (const filter of Object.values(state)) checkFilterValues(column, filter)

    return undefined
  } catch (error) {
    return toIssue(error, 'INVALID_PARAM', column)
  }
}

/**
 * Returns a copy of the model with each column whose values the individual
 * codec rejects removed (#308). Only a built-in text, number or date filter
 * with one condition is checked, with the rules of `individual()`: a number
 * is a finite number that is not rounded, a date is a real `YYYY-MM-DD`
 * date, and a range is in order. Combined conditions and the models of a
 * multi filter are checked only for the kind of each value. Set and custom
 * models are kept as they are. Each dropped column is reported through
 * `config.onParseError` with the code and the column that `individual()`
 * gives, wrapped in `InvalidSerializationError(format, cause)`.
 */
function dropInvalidValues(
  model: FilterModel,
  config: AGGridUrlSyncConfig | undefined,
  format: SerializationFormat
): FilterModel {
  const cfg = resolveOptions(config)

  const kept = Object.entries(model).filter(([column, entry]) => {
    if (!isColumnModel(entry)) return true

    const issue = valueIssue(column, entry, cfg)

    if (issue) reportIssue(cfg, new InvalidSerializationError(format, issue))

    return issue === undefined
  })

  // Own keys, so a column named `__proto__` stays a column
  return Object.fromEntries(kept)
}

/**
 * The model of a json or base64 value, after the checks that a link from
 * outside the app gets: the length of each text value, and the values of
 * each built-in filter (#213, #308)
 */
function checkedModel(
  value: string,
  config: AGGridUrlSyncConfig | undefined,
  format: SerializationFormat
): FilterModel {
  return dropInvalidValues(
    dropOverLengthTextValues(parseAndValidateJson(value), config, format),
    config,
    format
  )
}

/**
 * A column of a JSON value as an AG Grid model. A column in the 0.5 form
 * (the library's own filter state, for example `type: 'eq'`) is converted,
 * so old links still open. Where the two forms overlap, they are the same.
 *
 * The 0.5 form has no other fields. A column with a field of its own is a
 * custom model, and the parse would drop that field, so it is kept as it is
 * (#282 review).
 */
function fromJsonColumn(column: ColumnModel): ColumnModel | AGGridFilter {
  const old = v.safeParse(ColumnFilterSchema, column)

  return old.success &&
    Object.keys(old.output).length === Object.keys(column).length
    ? convertToAGGridFilter(old.output)
    : column
}

/**
 * Parse JSON and validate its structure. Does no length or value checks.
 *
 * The value must be a JSON object that is not an array: an array is not a
 * map of columns (#308). A column's model is kept as it is: any valid AG
 * Grid filter model round-trips (#225).
 */
function parseAndValidateJson(value: string): FilterModel {
  try {
    const json: unknown = JSON.parse(value)

    // Checked, not parsed: Valibot's record output leaves out a `__proto__`
    // key, and here that key is a column name like any other
    // JsonObjectSchema takes an array too: its indexes would be columns
    if (Array.isArray(json) || !v.is(JsonObjectSchema, json)) {
      throw new Error('Invalid JSON: must be an object')
    }

    // A custom filter's model can be any JSON value. Null is no filter.
    const entries = Object.entries(json)
      .filter(([, filter]) => filter !== null)
      .map(
        ([columnId, filter]) =>
          [
            columnId,
            isColumnModel(filter) ? fromJsonColumn(filter) : filter
          ] as const
      )

    // Object.fromEntries creates own keys, so a column named `__proto__`
    // stays a column. An assignment to a plain object would call the
    // prototype setter instead.
    return Object.fromEntries(entries)
  } catch (error) {
    throw new Error(`JSON parsing failed: ${toError(error).message}`)
  }
}

/** The JSON of a model, with sorted keys: equal models give equal URLs */
function toJson(
  model: FilterModel,
  config: AGGridUrlSyncConfig | undefined,
  format: SerializationFormat
): string {
  return stableJson(
    dropOverLengthTextValues(heldColumns(model), config, format)
  )
}

/**
 * QueryString format serializer
 * Writes the individual filter parameters as one query string value
 */
export class QueryStringSerializer implements FormatSerializer {
  readonly format: SerializationFormat = 'querystring'

  serialize(model: FilterModel, config?: AGGridUrlSyncConfig): string {
    // A column that the format cannot hold is reported as it is (#225)
    const state = modelToState(model, config)

    return serializeFilters(state, innerConfig(config)).toString()
  }

  deserialize(value: string, config?: AGGridUrlSyncConfig): FilterModel {
    return stateToModel(
      parseIndividualParams(new URLSearchParams(value), innerConfig(config))
    )
  }
}

/**
 * Config for the parameters inside a grouped querystring value.
 *
 * Takes the caller's validation and error handling. Keeps the default
 * parameter prefix, so grouped URLs do not change when the caller's prefix
 * changes, and URLs that already exist still parse.
 */
function innerConfig(config?: AGGridUrlSyncConfig): ResolvedOptions {
  const outer = resolveOptions(config)

  return {
    ...DEFAULT_CONFIG,
    maxValueLength: outer.maxValueLength,
    // The params inside name the same columns (#224)
    columnTypes: outer.columnTypes,
    // Errors for parameters inside the grouped value are wrapped like the
    // other grouped serialization errors. The original error is the cause.
    onParseError: error =>
      reportIssue(outer, new InvalidSerializationError('querystring', error))
  }
}

/**
 * JSON format serializer
 * Serializes the AG Grid filter model directly as JSON. A read checks the
 * values of the built-in text, number and date filters, as the individual
 * codec does (#308).
 */
export class JsonSerializer implements FormatSerializer {
  readonly format: SerializationFormat = 'json'

  serialize(model: FilterModel, config?: AGGridUrlSyncConfig): string {
    return toJson(model, config, 'json')
  }

  deserialize(value: string, config?: AGGridUrlSyncConfig): FilterModel {
    return checkedModel(value, config, 'json')
  }
}

/**
 * Base64 format serializer
 * JSON encoded then base64 encoded for maximum compactness. A read checks
 * the values as the JSON format does (#308).
 */
export class Base64Serializer implements FormatSerializer {
  readonly format: SerializationFormat = 'base64'

  serialize(model: FilterModel, config?: AGGridUrlSyncConfig): string {
    return btoa(escapeNonAscii(toJson(model, config, 'base64')))
  }

  deserialize(value: string, config?: AGGridUrlSyncConfig): FilterModel {
    try {
      return checkedModel(atob(value), config, 'base64')
    } catch (error) {
      // An issue that throwOnError threw is not wrapped again (#229)
      rethrowIfThrown(error)

      throw new Error(`Base64 decoding failed: ${toError(error).message}`)
    }
  }
}

/**
 * Write each non-ASCII character in a JSON string as a `\uXXXX` escape.
 *
 * `btoa` accepts Latin-1 characters only, so CJK text or emoji made it throw
 * (#212). After this step the JSON is ASCII only, and `JSON.parse` gives back
 * the same text. Characters outside the BMP (such as emoji) are two UTF-16
 * code units, so they become two escapes, and `JSON.parse` joins them again.
 *
 * The decoder does not change: `atob` then `JSON.parse`. So links made before
 * #212 decode exactly as before, and ASCII text gives the same output.
 */
function escapeNonAscii(json: string): string {
  return json.replace(
    /[\u0080-\uffff]/g,
    char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}
