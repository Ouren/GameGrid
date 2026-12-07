; Custom assisted NSIS wizard script for GameGrid (classic 2000s style).
; Rules:
; - GameGrid always installs per-user without UAC/elevation.
; - Keep !ifndef BUILD_UNINSTALLER around installer-only variables/functions so -WX stays clean.
; - Keep !ifndef HIDE_RUN_AFTER_FINISH in customFinishPage so smoke:installer stays silent.

!ifndef BUILD_UNINSTALLER
  Var CreateDesktopShortcut
  Var DesktopCheckbox
  Var ShortcutsLabel
  Var ShortcutsDialog
!endif

!macro customInit
  StrCpy $CreateDesktopShortcut "0"
!macroend

!macro customInstallMode
  ; Per-user only, without showing the disabled All Users / Single User radio page.
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE_3LINES
  !define MUI_WELCOMEPAGE_TITLE "Welcome to the GameGrid Setup Wizard"
  !define MUI_WELCOMEPAGE_TEXT "This wizard will install GameGrid on your computer for your user account (no administrator rights needed).$\r$\n$\r$\nAfter installation finishes, GameGrid can open its Setup Wizard to set up your first profile, project, and optional services such as GitHub.$\r$\n$\r$\nClick Next to continue."
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customPageAfterChangeDir
  PageEx custom
    PageCallbacks GameGridShortcutsPre GameGridShortcutsLeave
  PageExEnd

  Function GameGridShortcutsPre
    ${If} ${isUpdated}
    ${OrIf} ${Silent}
      Abort
    ${EndIf}

    !insertmacro MUI_HEADER_TEXT "Choose Shortcuts" "Choose which shortcuts Setup should create for GameGrid."

    nsDialogs::Create 1018
    Pop $ShortcutsDialog
    ${If} $ShortcutsDialog == error
      Abort
    ${EndIf}

    ${NSD_CreateLabel} 0u 0u 300u 26u "Setup always creates a Start Menu shortcut for your user account.$\r$\nYou can also add a shortcut on your Desktop:"
    Pop $ShortcutsLabel

    ${NSD_CreateCheckbox} 12u 34u 280u 14u "Create a Desktop shortcut"
    Pop $DesktopCheckbox
    ${If} $CreateDesktopShortcut == "1"
      ${NSD_Check} $DesktopCheckbox
    ${EndIf}

    nsDialogs::Show
  FunctionEnd

  Function GameGridShortcutsLeave
    ${NSD_GetState} $DesktopCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $CreateDesktopShortcut "1"
    ${Else}
      StrCpy $CreateDesktopShortcut "0"
    ${EndIf}
  FunctionEnd
!macroend

!macro customInstall
  ${IfNot} ${Silent}
  ${AndIf} $CreateDesktopShortcut == "1"
    CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
  ${EndIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isKeepShortcuts}
    ${if} ${FileExists} "$oldDesktopLink"
      WinShell::UninstShortcut "$oldDesktopLink"
      Delete "$oldDesktopLink"
    ${endIf}
    ${if} "$newDesktopLink" != "$oldDesktopLink"
    ${andIf} ${FileExists} "$newDesktopLink"
      WinShell::UninstShortcut "$newDesktopLink"
      Delete "$newDesktopLink"
    ${endIf}
    System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
  ${endIf}
!macroend

!macro customFinishPage
  !define MUI_FINISHPAGE_TITLE_3LINES
  !define MUI_FINISHPAGE_TITLE "Completing the GameGrid Setup Wizard"
  !define MUI_FINISHPAGE_TEXT "GameGrid has been installed on your computer.$\r$\n$\r$\nClick Finish to close this wizard."
  !ifndef HIDE_RUN_AFTER_FINISH
    Function GameGridStartAfterFinish
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 "--setup-wizard"
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$appExe" "open" "$1"
    FunctionEnd

    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_TEXT "Launch GameGrid and open Setup Wizard"
    !define MUI_FINISHPAGE_RUN_FUNCTION "GameGridStartAfterFinish"
  !endif
  !insertmacro MUI_PAGE_FINISH
!macroend
