import Placeholder from '@tiptap/extension-placeholder'
import StarterKit from '@tiptap/starter-kit'

import { isSafeHref } from '@/model/noteBody'

/**
 * The note editor's schema is the server's allowlist: paragraphs, headings 1 to 3, bold, italic, strike,
 * code, lists, quotes, code blocks, rules and links. No images, no underline. Links are only http(s)
 * and mailto, open in a new window and never get the opener.
 */
export const noteExtensions = (placeholder?: string, editable = true) => [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    underline: false,
    link: {
      openOnClick: !editable,
      autolink: false,
      linkOnPaste: true,
      protocols: ['http', 'https', 'mailto'],
      isAllowedUri: (url: string) => isSafeHref(url),
      HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' },
    },
  }),
  ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
]

type Json = Record<string, unknown>

/**
 * The editor's link mark carries a `title` attribute (null unless set) that the server's schema does not
 * allow. Drop it when it is empty, everywhere in the document, so a link made in the editor is accepted.
 * Anything else the server refuses still comes back as a message.
 */
export function cleanNoteDoc(doc: Json): Json {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk)
    if (!node || typeof node !== 'object') return node
    const n = { ...(node as Json) }
    if (n.type === 'link' && n.attrs && typeof n.attrs === 'object') {
      const { title, ...rest } = n.attrs as Json
      n.attrs = title === null || title === undefined || title === '' ? rest : { ...rest, title }
    }
    for (const k of ['content', 'marks']) if (n[k]) n[k] = walk(n[k])
    return n
  }
  return walk(doc) as Json
}
