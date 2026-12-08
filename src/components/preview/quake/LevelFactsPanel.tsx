/**
 * What the level holds, for people who do not build levels (docs/engines/quake.md §2.7). Only what
 * the stored analysis does not already say. Every string from the file is React text.
 */
import { useMemo, useState, type CSSProperties } from 'react'

import type { ViewerScene } from '@/engine/quake/viewerScene'

import { levelFacts, type LevelFacts } from './levelFacts'
import type { DecodedImage } from './loadTextures'

const term: CSSProperties = { fontWeight: 700 }
const num = (n: number) => n.toLocaleString('en-US')
const count = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`

interface Props {
  scene: ViewerScene
  images: ReadonlyMap<string, DecodedImage>
  fileName: string
  /** Whether the "About this level" tab is currently active (defaults to true when rendered standalone). */
  active?: boolean
  /** Tabpanel id / labelledby when hosted inside the bottom inspector tabs. */
  panelId?: string
  tabId?: string
}

function Facts({ facts }: { facts: LevelFacts }) {
  const { size } = facts
  return (
    <>
      <dl style={{ display: 'grid', gridTemplateColumns: 'fit-content(45%) minmax(0, 1fr)', gap: '2px 12px', margin: '4px 0', overflowWrap: 'anywhere' }}>
        <dt style={term}>{facts.nameFrom === 'title' ? 'Title' : 'File name'}</dt>
        <dd style={{ margin: 0 }} data-testid="quake-fact-name">
          {facts.name}
        </dd>
        <dt style={term}>{facts.sizeOf === 'brushes' ? 'Size of the level' : 'Size of the area with point entities'}</dt>
        <dd style={{ margin: 0 }} data-testid="quake-fact-size">
          {size ? `${num(size.east)} west to east × ${num(size.north)} south to north × ${num(size.up)} high, in map units` : 'Nothing to measure'}
        </dd>
        <dt style={term}>Layers and groups</dt>
        <dd style={{ margin: 0 }} data-testid="quake-fact-layers">
          {count(facts.layers, 'layer', 'layers')} besides the default one, {count(facts.groups, 'group', 'groups')}
        </dd>
        <dt style={term}>Textures</dt>
        <dd style={{ margin: 0 }} data-testid="quake-fact-textures">
          {num(facts.texturesFound)} shown, {num(facts.texturesMissing)} missing (not found, too large or unreadable)
        </dd>
        <dt style={term}>Entities</dt>
        <dd style={{ margin: 0 }}>{count(facts.entities, 'entity', 'entities')}, not counting the world, layers and groups</dd>
      </dl>
      {facts.classes.length > 0 && (
        <div style={{ maxHeight: 220, overflow: 'auto', maxWidth: 480 }} tabIndex={0} role="group" aria-label="Entities by class">
          <table data-testid="quake-fact-classes" style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr>
                <th scope="col" style={{ textAlign: 'left' }}>
                  Class
                </th>
                <th scope="col" style={{ textAlign: 'right' }}>
                  Entities
                </th>
              </tr>
            </thead>
            <tbody>
              {facts.classes.map((each) => (
                // Two classes may be shown alike once cut; their counts are then merged into one row.
                <tr key={each.name}>
                  <td style={{ overflowWrap: 'anywhere' }}>{each.name}</td>
                  <td style={{ textAlign: 'right' }}>{num(each.count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {facts.moreClasses > 0 && (
        <p style={{ margin: '4px 0' }}>
          And {count(facts.moreClasses, 'more class', 'more classes')} with {count(facts.moreEntities, 'entity', 'entities')}.
        </p>
      )}
    </>
  )
}

/** Counted only once the panel has been opened. */
function Counted({ scene, images, fileName }: Pick<Props, 'scene' | 'images' | 'fileName'>) {
  const facts = useMemo(() => levelFacts(scene, fileName, images), [scene, fileName, images])
  return <Facts facts={facts} />
}

export function LevelFactsPanel({ active = true, panelId, tabId, scene, images, fileName }: Props) {
  const [opened, setOpened] = useState(active)
  if (active && !opened) setOpened(true)
  return (
    <div id={panelId} role={panelId ? 'tabpanel' : undefined} aria-labelledby={tabId} data-testid="quake-level-facts" hidden={!active}>
      {opened && <Counted scene={scene} images={images} fileName={fileName} />}
    </div>
  )
}
