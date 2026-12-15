; Custom assisted NSIS wizard script for GameGrid (classic 2000s style).
; Rules:
; - GameGrid always installs per-user without UAC/elevation.
; - Keep !ifndef BUILD_UNINSTALLER around installer-only variables/functions so -WX stays clean.
; - Keep !ifndef HIDE_RUN_AFTER_FINISH in customFinishPage so smoke:installer stays silent.

!include "LogicLib.nsh"

!define MUI_BGCOLOR "ECE9D8"
!define MUI_TEXTCOLOR "111111"
!define MUI_HEADERIMAGE_BITMAP_STRETCH AspectFitHeight

!ifndef BUILD_UNINSTALLER
  Var CreateDesktopShortcut
  Var DesktopCheckbox
  Var ShortcutsLabel
  Var ShortcutsDialog
  Var StyledDirHwnd
  !define MUI_CUSTOMFUNCTION_GUIINIT GameGridGuiInit
!else
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.GameGridGuiInit
!endif

!macro customHeader
  ; Disable Windows visual styles (ComCtl32 v6) so dialogs, 3D buttons, sunken boxes,
  ; and the navy progress bar use authentic Windows 2000 classic chrome.
  XPStyle off
  ManifestDPIAware true
  SetFont "Tahoma" 8
  !ifdef BUILD_UNINSTALLER
    Function un.GameGridFinishShow
      SetCtlColors $mui.FinishPage.Title 0x0A246A 0xECE9D8
      SetCtlColors $mui.FinishPage.Text 0x111111 0xECE9D8
    FunctionEnd
  !endif
!macroend

!macro GameGridStyleOuterDialog
  SetCtlColors $HWNDPARENT 0x111111 0xECE9D8
  GetDlgItem $0 $HWNDPARENT 1028
  ${If} $0 != 0
    SetCtlColors $0 0x4A4840 0xECE9D8
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1256
  ${If} $0 != 0
    SetCtlColors $0 0x4A4840 0xECE9D8
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1034
  ${If} $0 != 0
    SetCtlColors $0 0xFFFFFF 0x0B2242
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1046
  ${If} $0 != 0
    SetCtlColors $0 0xFFFFFF 0x0B2242
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1037
  ${If} $0 != 0
    SetCtlColors $0 0xFFFFFF 0x0B2242
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1038
  ${If} $0 != 0
    SetCtlColors $0 0xD9ECFF 0x0B2242
  ${EndIf}
!macroend

!macro GameGridStyleInstFilesPage
  FindWindow $0 "#32770" "" $HWNDPARENT
  ${If} $0 != 0
    SetCtlColors $0 0x111111 0xECE9D8
    GetDlgItem $1 $0 1006
    ${If} $1 != 0
      SetCtlColors $1 0x111111 0xECE9D8
    ${EndIf}
    GetDlgItem $1 $0 1004
    ${If} $1 != 0
      SendMessage $1 ${PBM_SETBARCOLOR} 0 0x006A240A
      SendMessage $1 ${PBM_SETBKCOLOR} 0 0x00FFFFFF
    ${EndIf}
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
  Function GameGridGuiInit
    !insertmacro GameGridStyleOuterDialog
  FunctionEnd

  Function .onVerifyInstDir
    FindWindow $0 "#32770" "" $HWNDPARENT
    ${If} $0 != 0
    ${AndIf} $0 != $StyledDirHwnd
      StrCpy $StyledDirHwnd $0
      SetCtlColors $0 0x111111 0xECE9D8
      GetDlgItem $1 $0 1006
      ${If} $1 != 0
        SetCtlColors $1 0x111111 0xECE9D8
      ${EndIf}
      GetDlgItem $1 $0 1020
      ${If} $1 != 0
        SetCtlColors $1 0x111111 0xECE9D8
      ${EndIf}
      GetDlgItem $1 $0 1023
      ${If} $1 != 0
        SetCtlColors $1 0x111111 0xECE9D8
      ${EndIf}
      GetDlgItem $1 $0 1024
      ${If} $1 != 0
        SetCtlColors $1 0x111111 0xECE9D8
      ${EndIf}
    ${EndIf}
  FunctionEnd
!else
  Function un.GameGridGuiInit
    !insertmacro GameGridStyleOuterDialog
  FunctionEnd
!endif

!macro customInit
  StrCpy $CreateDesktopShortcut "0"
  StrCpy $StyledDirHwnd "0"
!macroend

!macro customInstallMode
  ; Per-user only, without showing the disabled All Users / Single User radio page.
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE_3LINES
  !define MUI_WELCOMEPAGE_TITLE "Welcome to the GameGrid Setup Wizard"
  !define MUI_WELCOMEPAGE_TEXT "This wizard will install GameGrid on your computer for your user account (no administrator rights needed).$\r$\n$\r$\nAfter installation finishes, GameGrid can open its Setup Wizard to set up your first profile, project, and optional services such as GitHub.$\r$\n$\r$\nClick Next to continue."
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW GameGridWelcomeShow
  !insertmacro MUI_PAGE_WELCOME

  Function GameGridWelcomeShow
    SetCtlColors $mui.WelcomePage.Title 0x0A246A 0xECE9D8
    SetCtlColors $mui.WelcomePage.Text 0x111111 0xECE9D8
  FunctionEnd

  Function GameGridLicenseShow
    FindWindow $0 "#32770" "" $HWNDPARENT
    ${If} $0 != 0
      SetCtlColors $0 0x111111 0xECE9D8
      GetDlgItem $1 $0 1006
      ${If} $1 != 0
        SetCtlColors $1 0x111111 0xECE9D8
      ${EndIf}
      GetDlgItem $1 $0 1040
      ${If} $1 != 0
        SetCtlColors $1 0x111111 0xECE9D8
      ${EndIf}
    ${EndIf}
  FunctionEnd
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW GameGridLicenseShow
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
    SetCtlColors $ShortcutsDialog 0x111111 0xECE9D8

    ${NSD_CreateLabel} 0u 0u 300u 26u "Setup always creates a Start Menu shortcut for your user account.$\r$\nYou can also add a shortcut on your Desktop:"
    Pop $ShortcutsLabel
    SetCtlColors $ShortcutsLabel 0x111111 0xECE9D8

    ${NSD_CreateCheckbox} 12u 34u 280u 14u "Create a Desktop shortcut"
    Pop $DesktopCheckbox
    SetCtlColors $DesktopCheckbox 0x111111 0xECE9D8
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

  Function GameGridInstFilesShow
    !insertmacro GameGridStyleInstFilesPage
  FunctionEnd
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW GameGridInstFilesShow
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

!macro customUnWelcomePage
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.GameGridWelcomeShow
  !insertmacro MUI_UNPAGE_WELCOME

  Function un.GameGridWelcomeShow
    SetCtlColors $mui.WelcomePage.Title 0x0A246A 0xECE9D8
    SetCtlColors $mui.WelcomePage.Text 0x111111 0xECE9D8
  FunctionEnd
!macroend

!macro customUnInstall
  ${IfNot} ${Silent}
    !insertmacro GameGridStyleInstFilesPage
  ${EndIf}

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

!macro customUninstallPage
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.GameGridFinishShow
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
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW GameGridFinishShow
  !insertmacro MUI_PAGE_FINISH

  Function GameGridFinishShow
    SetCtlColors $mui.FinishPage.Title 0x0A246A 0xECE9D8
    SetCtlColors $mui.FinishPage.Text 0x111111 0xECE9D8
    !ifndef HIDE_RUN_AFTER_FINISH
      SetCtlColors $mui.FinishPage.Run 0x111111 0xECE9D8
    !endif
  FunctionEnd
!macroend
