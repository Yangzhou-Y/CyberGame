!macro CG_INSTALL_ERROR MESSAGE CODE
  DetailPrint "${MESSAGE}"
  IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "${MESSAGE}"
  SetErrorLevel ${CODE}
  Quit
!macroend

; The Tauri upgrade page normally selects "uninstall first". If the entire
; saved directory disappeared, that would run a non-existent uninstaller.
; The GUI hook is expanded after Tauri declares the reinstall page variables.
!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_CUSTOMFUNCTION_GUIINIT CG_InitWizard
  Function CG_InitWizard
    Call CG_CheckRegistrationAccess
    ${If} $PreviousInstallDir == ""
    ${OrIf} $INSTDIR != $PreviousInstallDir
      Return
    ${EndIf}
    Push $0
    Push $1
    Push $2
    StrCpy $0 $PreviousInstallDir
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1 ?e'
    Pop $2
    ; Only ERROR_FILE_NOT_FOUND or ERROR_PATH_NOT_FOUND. An inaccessible
    ; directory is not evidence that a previous installation is gone.
    StrCmp $1 -1 0 cg_done
    StrCmp $2 2 +2
    StrCmp $2 3 0 cg_done
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "DisplayName"
    StrCmp $1 "${PRODUCTNAME}" 0 cg_done
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "Publisher"
    StrCmp $1 "${MANUFACTURER}" 0 cg_done
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "InstallLocation"
    StrCmp $1 '$\"$0$\"' 0 cg_done
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "UninstallString"
    StrCmp $1 '$\"$0\uninstall.exe$\"' 0 cg_done
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "DisplayVersion"
    StrCmp $1 "" cg_done
    nsis_tauri_utils::SemverCompare "${VERSION}" $1
    Pop $2
    ${If} $2 == 1
      ; Keep the user's choice editable, and retain Tauri's other defaults.
      StrCpy $ReinstallPageCheck 2
    ${EndIf}
    cg_done:
    Pop $2
    Pop $1
    Pop $0
    ClearErrors
  FunctionEnd

  ; Probe both current-user registrations without writing a test value.
  ; If absent, check creation rights on the closest existing parent.
  Function CG_CheckRegistrationAccess
    Push $0
    StrCpy $0 "${UNINSTKEY}"
    Call CG_CheckKey
    StrCpy $0 "${MANUPRODUCTKEY}"
    Call CG_CheckKey
    Pop $0
    ClearErrors
  FunctionEnd

  Function CG_CheckKey
    Push $1
    Push $2
    Push $3
    StrCpy $1 0x102 ; KEY_WOW64_64KEY | KEY_SET_VALUE
    cg_open:
    System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w r0, i 0, i r1, *p .r2) i.r3'
    ${If} $3 == 0
      System::Call 'advapi32::RegCloseKey(p r2)'
    ${ElseIf} $3 == 2
      ${GetParent} "$0" $0
      StrCpy $1 0x104 ; KEY_WOW64_64KEY | KEY_CREATE_SUB_KEY
      StrCmp $0 "" 0 cg_open
    ${ElseIf} $3 == 5
      !insertmacro CG_INSTALL_ERROR "Windows 拒绝写入当前用户的安装登记。请在允许安装应用的用户环境中重试，或使用 CyberGame 便携版。" 6
    ${EndIf}
    Pop $3
    Pop $2
    Pop $1
  FunctionEnd
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Silent installs skip .onGUIInit. Recheck before copying in all modes.
  Call CG_CheckRegistrationAccess
  Push $0
  ClearErrors
  SetOutPath "$INSTDIR"
  ${If} ${Errors}
    !insertmacro CG_INSTALL_ERROR "无法打开安装目录：$INSTDIR$\r$\n请检查目录是否可访问，或重新安装并选择可写的位置。" 2
  ${EndIf}
  ClearErrors
  GetTempFileName $0 "$INSTDIR"
  ${If} ${Errors}
  ${OrIf} $0 == ""
    !insertmacro CG_INSTALL_ERROR "无法写入安装目录：$INSTDIR" 4
  ${EndIf}
  Delete "$0"
  Pop $0
  ClearErrors
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Tauri bundles the WebView2 loader for targets that require a separate DLL.
  ; MSVC links it statically, so check only the common installer outputs here.
  ${IfNot} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
  ${OrIfNot} ${FileExists} "$INSTDIR\uninstall.exe"
    !insertmacro CG_INSTALL_ERROR "安装文件不完整：$INSTDIR" 5
  ${EndIf}
  Push $0
  Push $1
  Push $2
  Push $3
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
  ReadRegStr $1 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ReadRegStr $2 SHCTX "${UNINSTKEY}" "InstallLocation"
  ReadRegStr $3 SHCTX "${MANUPRODUCTKEY}" ""
  ${If} $0 != '$\"$INSTDIR\uninstall.exe$\"'
  ${OrIf} $1 != "${VERSION}"
  ${OrIf} $2 != '$\"$INSTDIR$\"'
  ${OrIf} $3 != "$INSTDIR"
    !insertmacro CG_INSTALL_ERROR "程序文件已复制，但 Windows 安装登记不完整。可从安装目录运行 uninstall.exe。$INSTDIR" 3
  ${EndIf}
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  ClearErrors
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
  ${AndIfNot} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    Push $0
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.nexus.optimize"
    StrCmp $0 '"$INSTDIR\${MAINBINARYNAME}.exe"' 0 +2
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.nexus.optimize"
    Pop $0
    ClearErrors
  ${EndIf}
!macroend
