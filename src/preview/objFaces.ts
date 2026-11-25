/**
 * three.js OBJLoader turns a whole object into lines (or points) as soon as it sees one `l` (or `p`)
 * statement, so its faces are lost. When a file has faces, those statements are removed before parsing.
 * A file without faces is returned unchanged, so a point set still shows.
 */
export function dropLinesAndPointsFromFacedObj(text: string): string {
  // Same line joining as OBJLoader, so a continued `l` statement is removed whole.
  const joined = text.replace(/\r\n/g, '\n').replace(/\\\n/g, '')
  if (!/^[ \t]*f[ \t]/m.test(joined)) return text
  return joined.replace(/^[ \t]*[lp][ \t][^\n]*/gm, '')
}
