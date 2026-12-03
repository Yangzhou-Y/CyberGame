!macro CG_INSTALL_ERROR MESSAGE CODE
  DetailPrint "${MESSAGE}"
  IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "${MESSAGE}"
  SetErrorLevel ${CODE}
  Quit
!macroend

!macro NSIS_HOOK_PREINSTALL
  Push $0
  ClearErrors
  SetOutPath "$INSTDIR"
  ${If} ${Errors}
    !insertmacro CG_INSTALL_ERROR "无法打开安装目录：$INSTDIR" 2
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
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
  ReadRegStr $1 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${If} $0 != '$\"$INSTDIR\uninstall.exe$\"'
  ${OrIf} $1 != "${VERSION}"
    !insertmacro CG_INSTALL_ERROR "程序文件已复制，但 Windows 未保存卸载登记。可从安装目录运行 uninstall.exe。$INSTDIR" 3
  ${EndIf}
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
