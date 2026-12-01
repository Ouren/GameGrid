/**
 * Characters that show nothing or reorder what is shown. The write contract (./writeOps.ts) and
 * main's content check refuse them in text GameGrid sends, and main's windows write them out in
 * what they show. Every pattern is written with escapes: none of these sits in this file.
 */

/** The three subdivision flags in use: a black flag, five tag letters and a cancel tag. */
const FLAGS = String.raw`\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}`
/** A variation selector where emoji use one: after a pictograph, or inside a keycap. */
const EMOJI_SELECTOR = String.raw`(?<=\p{Extended_Pictographic})[\uFE0E\uFE0F]|(?<=[#*0-9])\uFE0F(?=\u20E3)`
/** A zero-width joiner where emoji use one: between two pictographs, the first with its selector or skin tone. */
const EMOJI_JOINER = String.raw`(?<=\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)\u200D(?=\p{Extended_Pictographic})`
const ALLOWED = new RegExp(`${FLAGS}|${EMOJI_SELECTOR}|${EMOJI_JOINER}`, 'gu')
/**
 * Every default-ignorable and format character (they show nothing or reorder what is shown), with
 * controls but tab and line ends, line and paragraph separators, specials and lone surrogates.
 */
const INVISIBLE_CLASS = String.raw`[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029\uFFF0-\uFFFB]|\p{Default_Ignorable_Code_Point}|\p{Cf}|\p{Surrogate}`
const INVISIBLE = new RegExp(INVISIBLE_CLASS, 'u')
/** For showing: a carriage return that is not part of a line end is hidden too. */
const SHOWN_AS_CODE = new RegExp(`${INVISIBLE_CLASS}|\\r`, 'u')

export const hidesCharacters = (s: string): boolean => INVISIBLE.test(s.replace(ALLOWED, ''))

const code = (c: string) => `\u27E8U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}\u27E9`

/** The text with every hidden character written out as its code point. Line ends become \n. */
export function showInvisible(text: string): string {
  const s = text.replace(/\r\n/g, '\n')
  // Where an emoji uses one of these as it should, it is left alone.
  const allowed = new Set<number>()
  for (const m of s.matchAll(ALLOWED)) for (let i = m.index; i < m.index + m[0].length; i++) allowed.add(i)
  let out = ''
  let index = 0
  for (const c of s) {
    out += !allowed.has(index) && SHOWN_AS_CODE.test(c) ? code(c) : c
    index += c.length
  }
  return out
}
