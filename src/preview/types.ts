/** Preview sources: what the client viewers draw. Contract: docs/contracts/step-7-preview.md §3. */
export type PreviewSource =
  | { kind: 'mesh'; glbUrl: string; resolveBase: string; fileRecordId: string | number }
  | { kind: 'fbx'; url: string; resolveBase: string; fileRecordId: string | number; unitScaleCm?: number; upAxis?: number }
  | { kind: 'sprite'; frames: string[]; fps: number; width?: number; height?: number }
  | { kind: 'image'; url: string }
  | { kind: 'none'; reason: string }
