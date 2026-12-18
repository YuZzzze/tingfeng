Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
Name "听风 ${LABEL}"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\TingFeng-${EDITION}"
RequestExecutionLevel user
SetCompressor zlib
SetDatablockOptimize on
!define MUI_ICON "${STAGE}\assets\app.ico"
!define MUI_UNICON "${STAGE}\assets\app.ico"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${ENTRY}"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK "请在 64 位 Windows 上安装。"
    Abort
  ${EndIf}
FunctionEnd

Section "听风"
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$DESKTOP\听风${LABEL}.lnk" "$INSTDIR\${ENTRY}" "" "$INSTDIR\assets\app.ico"
  CreateShortCut "$SMPROGRAMS\听风${LABEL}.lnk" "$INSTDIR\${ENTRY}" "" "$INSTDIR\assets\app.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\TingFeng-${EDITION}" "DisplayName" "听风 · ${LABEL}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\TingFeng-${EDITION}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\TingFeng-${EDITION}" "DisplayIcon" "$INSTDIR\assets\app.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\TingFeng-${EDITION}" "DisplayVersion" "${VERSION}"
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\TingFeng-${EDITION}" +2
  Abort
  Delete "$DESKTOP\听风${LABEL}.lnk"
  Delete "$SMPROGRAMS\听风${LABEL}.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\TingFeng-${EDITION}"
  !include "${UNINSTALL_FILES}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
