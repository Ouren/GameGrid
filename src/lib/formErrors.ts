/**
 * Pure error-explanation helpers shared by Server Actions and server page helpers.
 * Zero Payload / Node imports.
 */

export type FieldErrors = Record<string, string>

export interface Explained {
  error: string
  /** Messages by custom field key (or by form field name for other fields). */
  fieldErrors: FieldErrors
}

/**
 * Turns whatever a failed save threw into text for the form: custom field problems by key
 * (CustomFieldsError `.issues`, or Payload's ValidationError `.data.errors` with paths like
 * `customFields.<key>`), other field problems by field name, else one general sentence.
 */
export function explain(e: unknown, fallback: string): Explained {
  const fieldErrors: FieldErrors = {}
  const add = (path: unknown, message: unknown) => {
    const key = String(path ?? '').replace(/^customFields\.?/, '') || 'customFields'
    if (message) fieldErrors[key] = fieldErrors[key] ?? String(message)
  }
  const err = e as { issues?: { path?: string; message?: string }[]; data?: { errors?: { path?: string; message?: string }[] } } | null
  if (Array.isArray(err?.issues)) for (const i of err.issues) add(i.path, i.message)
  else if (Array.isArray(err?.data?.errors)) for (const i of err.data.errors) add(i.path, i.message)
  const first = Object.values(fieldErrors)[0]
  // A problem that has no input to sit under (several unknown keys, or custom fields that are not an object) is shown as the main message.
  const orphan = Object.entries(fieldErrors).find(([k]) => !/^[a-z][a-z0-9_]{0,39}$/.test(k) || k === 'customFields')
  return { error: orphan ? orphan[1] : first ? 'Please fix the highlighted fields.' : fallback, fieldErrors }
}
