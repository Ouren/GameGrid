/**
 * Which file stands for each version in a comparison (top5 contract §3). A plain module.
 * The compare page takes two file ids, and a version may hold several files.
 */
export interface CompareFile {
  id: number
  name: string
}

export interface CompareVersion {
  versionId: number
  number: number
  files: CompareFile[]
}

const extOf = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase()
/** "hero_v002.glb" and "hero_v3.glb" are the same output. */
const stemOf = (name: string) => name.replace(/\.[^.]*$/, '').replace(/[_ .-]?v\d+$/i, '').toLowerCase()

/** The other version's counterpart of `file`: same name, then same stem and type, then same type, then its first file. */
export function counterpart(file: CompareFile, others: CompareFile[]): CompareFile | null {
  return (
    others.find((f) => f.id !== file.id && f.name.toLowerCase() === file.name.toLowerCase()) ??
    others.find((f) => f.id !== file.id && stemOf(f.name) === stemOf(file.name) && extOf(f.name) === extOf(file.name)) ??
    others.find((f) => f.id !== file.id && extOf(f.name) === extOf(file.name)) ??
    others.find((f) => f.id !== file.id) ??
    null
  )
}

/** The version to compare with by default: the newest one older than `number`, else the closest newer one. */
export function previousVersion(number: number, others: CompareVersion[]): CompareVersion | null {
  const older = others.filter((v) => v.number < number).sort((a, b) => b.number - a.number)
  return older[0] ?? [...others].sort((a, b) => a.number - b.number)[0] ?? null
}

/** `a` is the older side (left), `b` the one being looked at. */
export const compareHref = (a: number, b: number, versions: { va?: number; vb?: number } = {}) =>
  `/compare?a=${a}&b=${b}${versions.va ? `&va=${versions.va}` : ''}${versions.vb ? `&vb=${versions.vb}` : ''}`
