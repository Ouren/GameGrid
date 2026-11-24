/**
 * What the user is looking at, as last reported to POST /runtime/focus. Kept on globalThis and
 * light on purpose. The poster queue reads it to render the open and visible files first.
 */
interface Focus {
  fileId?: string
  visible: Set<string>
}
const G = globalThis as unknown as { __ggFocus?: Focus }
const state = (): Focus => (G.__ggFocus ??= { visible: new Set() })

export const setFocusedFile = (id: string | undefined): void => void (state().fileId = id)
export const setVisibleFiles = (ids: Iterable<string>): void => void (state().visible = new Set(ids))
export const getFocus = (): { fileId?: string; visible: string[] } => ({ fileId: state().fileId, visible: [...state().visible] })
