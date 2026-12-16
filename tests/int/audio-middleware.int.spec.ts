import { describe, expect, it } from 'vitest'

import { audioMiddlewareAnalyzer } from '@/analysis/audioMiddleware'
import type { FileDoc } from '@/analysis/types'
import { audioMiddlewareFacts } from '@/components/app/audioMiddlewareView'
import { extractFileSpecs } from '@/model/fileSpecs'
import type { FileAccess } from '@/storage/fileAccess'

function fakeMwAccess(bytes: Uint8Array, relPath: string): { access: FileAccess; file: FileDoc } {
  const name = relPath.split('/').pop()!
  const ext = name.split('.').pop()!
  return {
    access: {
      async readBytes(_id: string | number, maxBytes?: number) {
        return maxBytes !== undefined ? bytes.subarray(0, maxBytes) : bytes
      },
    } as unknown as FileAccess,
    file: { id: 303, name, relPath, ext, size: bytes.byteLength } as unknown as FileDoc,
  }
}

function buildWwiseBnk(): Uint8Array {
  const chunk = (tag: string, payload: Uint8Array) => {
    const out = new Uint8Array(8 + payload.length)
    for (let i = 0; i < 4; i++) out[i] = tag.charCodeAt(i)
    new DataView(out.buffer).setUint32(4, payload.length, true)
    out.set(payload, 8)
    return out
  }
  const bkhd = new Uint8Array(12)
  const bkhdDv = new DataView(bkhd.buffer)
  bkhdDv.setUint32(0, 145, true)
  bkhdDv.setUint32(4, 0x12345678, true)

  const didx = new Uint8Array(24) // 2 embedded WEM entries
  const data = new Uint8Array(64)
  const hirc = new Uint8Array(8)
  new DataView(hirc.buffer).setUint32(0, 5, true)

  const bankName = 'Ambience_Forest'
  const stid = new Uint8Array(8 + 5 + bankName.length)
  new DataView(stid.buffer).setUint32(0, 1, true)
  new DataView(stid.buffer).setUint32(4, 1, true)
  stid[12] = bankName.length
  for (let i = 0; i < bankName.length; i++) stid[13 + i] = bankName.charCodeAt(i)

  const parts = [chunk('BKHD', bkhd), chunk('DIDX', didx), chunk('DATA', data), chunk('HIRC', hirc), chunk('STID', stid)]
  const total = parts.reduce((s, p) => s + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

function buildFmodBank(): Uint8Array {
  // Build minimal RIFF/FEV + embedded SND chunk carrying FSB5 header + sample names
  const name = 'Footstep_Gravel_01'
  const nameOffsetTable = 4
  const nameBufLen = nameOffsetTable + name.length + 1
  const fsbHeaderLen = 60 + nameBufLen
  const fsb = new Uint8Array(fsbHeaderLen + 32)
  const fdv = new DataView(fsb.buffer)
  for (let i = 0; i < 4; i++) fsb[i] = 'FSB5'.charCodeAt(i)
  fdv.setUint32(4, 1, true) // version 1
  fdv.setUint32(8, 1, true) // numSamples
  fdv.setUint32(12, 0, true) // shBytes
  fdv.setUint32(16, nameBufLen, true) // nameBytes
  fdv.setUint32(20, 32, true) // sampleDataBytes
  fdv.setUint32(24, 15, true) // codec = VORBIS (15)
  fdv.setUint32(60, nameOffsetTable, true)
  for (let i = 0; i < name.length; i++) fsb[60 + nameOffsetTable + i] = name.charCodeAt(i)

  const sndChunk = new Uint8Array(8 + fsb.length)
  for (let i = 0; i < 4; i++) sndChunk[i] = 'SND '.charCodeAt(i)
  new DataView(sndChunk.buffer).setUint32(4, fsb.length, true)
  sndChunk.set(fsb, 8)

  const out = new Uint8Array(12 + sndChunk.length)
  for (let i = 0; i < 4; i++) out[i] = 'RIFF'.charCodeAt(i)
  new DataView(out.buffer).setUint32(4, 4 + sndChunk.length, true)
  for (let i = 0; i < 4; i++) out[8 + i] = 'FEV '.charCodeAt(i)
  out.set(sndChunk, 12)
  return out
}

describe('Wwise and FMOD audio middleware analyzer', () => {
  it('parses Wwise .wwu work units and emits audio-source references', async () => {
    const wwu = `<?xml version="1.0" encoding="utf-8"?>
<WwiseDocument Type="WorkUnit" SchemaVersion="110">
  <AudioObjects>
    <WorkUnit Name="Weapons">
      <ChildrenList>
        <Sound Name="LaserShot">
          <PropertyList>
            <Property Name="IsStreamingEnabled" Type="bool" Value="True"/>
          </PropertyList>
          <ChildrenList>
            <AudioFileSource Name="laser">
              <AudioFile>Originals/SFX/laser_shot.wav</AudioFile>
            </AudioFileSource>
          </ChildrenList>
        </Sound>
        <Event Name="Play_Laser" />
        <SoundBank Name="SB_Weapons" />
      </ChildrenList>
    </WorkUnit>
  </AudioObjects>
</WwiseDocument>`
    const { access, file } = fakeMwAccess(new TextEncoder().encode(wwu), 'Audio/Weapons.wwu')
    const res = await audioMiddlewareAnalyzer.analyze({ file, access })
    expect(res.notApplicable).toBeUndefined()
    expect(res.tags).toEqual(expect.arrayContaining(['audio', 'wwise', 'work-unit']))
    expect(res.metadata).toMatchObject({
      middleware: 'wwise',
      kind: 'work-unit',
      workUnitType: 'WorkUnit',
      schemaVersion: '110',
      counts: { sounds: 1, events: 1, soundBanks: 1, streamingSounds: 1 },
      eventNames: ['Play_Laser'],
      bankNames: ['SB_Weapons'],
    })
    expect(res.references).toEqual([{ kind: 'audio-source', targetPath: 'Audio/Originals/SFX/laser_shot.wav' }])
    expect(audioMiddlewareFacts('audio-middleware', res.metadata)?.title).toBe('Wwise Audio')
  })

  it('parses Wwise .bnk binary SoundBanks', async () => {
    const bnk = buildWwiseBnk()
    const { access, file } = fakeMwAccess(bnk, 'Audio/Ambience.bnk')
    const res = await audioMiddlewareAnalyzer.analyze({ file, access })
    expect(res.metadata).toMatchObject({
      middleware: 'wwise',
      kind: 'soundbank',
      bankVersion: 145,
      soundbankId: 0x12345678,
      embeddedWems: 2,
      mediaBytes: 64,
      hircObjects: 5,
      bankNames: ['Ambience_Forest'],
    })
  })

  it('parses FMOD .fspro projects and .bank FSB5 archives', async () => {
    const fspro = `<objects serializationModel="Studio.02.02.00">
  <object class="Event" id="{1}" />
  <object class="Bank" id="{2}" />
  <object class="AudioFile" id="{3}">
    <property name="assetPath"><value>SFX/explosion.wav</value></property>
  </object>
</objects>`
    const p = fakeMwAccess(new TextEncoder().encode(fspro), 'FMOD/Game.fspro')
    const pRes = await audioMiddlewareAnalyzer.analyze(p)
    expect(pRes.metadata).toMatchObject({
      middleware: 'fmod',
      kind: 'project',
      serializationModel: 'Studio.02.02.00',
      counts: { events: 1, banks: 1, audioFiles: 1 },
    })
    expect(pRes.references).toEqual([{ kind: 'audio-source', targetPath: 'FMOD/SFX/explosion.wav' }])

    const bank = fakeMwAccess(buildFmodBank(), 'FMOD/Build/Master.bank')
    const bRes = await audioMiddlewareAnalyzer.analyze(bank)
    expect(bRes.metadata).toMatchObject({
      middleware: 'fmod',
      kind: 'bank',
      fsbVersion: 1,
      sampleCount: 1,
      codec: 'VORBIS',
      sampleDataBytes: 32,
      sampleNames: ['Footstep_Gravel_01'],
    })
    const specs = extractFileSpecs({ ext: 'bank', size: 128 }, [{ analyzer: 'audio-middleware', data: bRes.metadata }])
    expect(specs.category).toBe('audio')
  })

  it('finds FSB5 inside an FMOD .bank SND chunk after a non-zero header preamble', async () => {
    const base = buildFmodBank()
    // Insert a 16-byte preamble at the start of the SND  chunk (offset 12 + 8 = 20)
    const header = base.slice(0, 20)
    const fsb = base.slice(20)
    const padded = new Uint8Array(header.length + 16 + fsb.length)
    padded.set(header, 0)
    padded.set(fsb, header.length + 16)
    const dv = new DataView(padded.buffer)
    dv.setUint32(4, padded.length - 8, true) // RIFF size
    dv.setUint32(16, 16 + fsb.length, true) // SND  chunk size

    const bank = fakeMwAccess(padded, 'FMOD/Build/Preamble.bank')
    const bRes = await audioMiddlewareAnalyzer.analyze(bank)
    expect(bRes.metadata).toMatchObject({
      middleware: 'fmod',
      kind: 'bank',
      fsbVersion: 1,
      sampleCount: 1,
      codec: 'VORBIS',
      sampleDataBytes: 32,
      sampleNames: ['Footstep_Gravel_01'],
    })
  })
})
