/**
 * Shared desktop IPC bridge contract exposed by `electron/preload.ts` on `window.gamegrid`.
 * Keeping one declaration avoids duplicate ad-hoc `window.gamegrid` casts across browser callers.
 */
export interface ExternalToolInfo {
  id: string
  name: string
  execPath: string
  argsTemplate: string[]
  extensions: string[]
  enabled: boolean
}

export interface DesktopShellResult {
  ok: boolean
  reason?: string
}

export interface DesktopAgentStatus {
  enabled: boolean
  allowWrites?: boolean
  url: string | null
  mcpScriptPath: string
}

export interface DesktopArmSendResult {
  ok: true
}

export interface DesktopArmSendFailure {
  ok: false
  reason: 'no-input' | 'cooling-down' | 'busy'
  retryAt?: string
}

export interface DesktopBridge {
  pickFolder(): Promise<{ path: string } | null>
  /** Opens the file with the OS default app. Refused for code, scripts and executables. */
  openFile(fileId: string | number): Promise<DesktopShellResult>
  /** Shows the file in Explorer/Finder. */
  revealFile(fileId: string | number): Promise<DesktopShellResult>
  /** Reads, saves and detects user-configured external applications in userData/tools.json. */
  listTools(): Promise<ExternalToolInfo[]>
  saveTools(tools: ExternalToolInfo[]): Promise<{ ok: boolean; reason?: string; tools: ExternalToolInfo[] }>
  detectTools(): Promise<Omit<ExternalToolInfo, 'id'>[]>
  pickExecutable(): Promise<{ path: string } | null>
  openFileWithTool(fileId: string | number, toolId: string): Promise<DesktopShellResult>
  /** Opens GameGrid's own log folder (userData/logs) in Explorer/Finder. Takes no arguments. */
  openLogFolder(): Promise<DesktopShellResult>
  /** Persists the current UI style/theme words so the boot splash matches on the next launch. */
  rememberAppearance(appearance: { style?: string; theme?: string; palette?: string }): Promise<void>
  /** Reads and updates the opt-in local agent (MCP) access toggles. */
  getAgentStatus(): Promise<DesktopAgentStatus>
  setAgentEnabled(enabled: boolean, opts?: { allowWrites?: boolean }): Promise<DesktopAgentStatus>
  /** Asks to use another GitHub App. The main process shows the id, and the user confirms or not. */
  githubSetClientId(clientId: string): Promise<DesktopShellResult>
  /** First thing in Send/Create clicks: checks real user input and arms main's next GitHub write for 30 s. */
  armGithubSend(): Promise<DesktopArmSendResult | DesktopArmSendFailure>
}

declare global {
  interface Window {
    /** Set by the Electron preload. Absent in a plain browser and in tests. */
    gamegrid?: Partial<DesktopBridge>
  }
}

/** Returns the Electron preload bridge when running inside the desktop shell, else `undefined`. */
export function getDesktopBridge(): Partial<DesktopBridge> | undefined {
  return typeof window === 'undefined' ? undefined : window.gamegrid
}
