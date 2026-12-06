# ---------------------------------------------------------------------------
# X Flow 共享 NSIS 安装逻辑（供 Setup 手动安装包与 Update 静默更新包共用）
# ---------------------------------------------------------------------------

!include "nsProcess.nsh"

!define XF_APP_EXE "${APP_EXECUTABLE_FILENAME}"

# 防御性兜底：若普通权限包在极端情况下仍处于低完整性 (< 8192)，尝试提权或提示
!macro preInit
  !ifndef BUILD_UNINSTALLER
    System::Store S
    System::Alloc 128
    Pop $0
    StrCpy $3 8192
    StrCmp $0 0 xfCheckedIntegrity
    System::Call 'advapi32::GetTokenInformation(p -4, i 25, p r0, i 128, *i .r1)i.r2'
    StrCmp $2 0 xfFreeIntegrity
    System::Call '*$0(p .r1)'
    System::Call 'advapi32::GetSidSubAuthority(p r1, i 0)p.r2'
    System::Call '*$2(i .r3)'
    xfFreeIntegrity:
    System::Free $0
    xfCheckedIntegrity:
    ${If} $3 < 8192
      ${StdUtils.TestParameter} $4 "xf-elevated"
      ${If} $4 == ""
        ${StdUtils.GetAllParameters} $5 0
        ${If} $5 == ""
          StrCpy $5 "--xf-elevated"
        ${Else}
          StrCpy $5 "$5 --xf-elevated"
        ${EndIf}
        System::Call 'shell32::ShellExecuteW(p 0, w "runas", w "$EXEPATH", w r5, w "$EXEDIR", i 1)p.r6'
        ${If} $6 > 32
          System::Store L
          SetErrorLevel 0
          Quit
        ${EndIf}
      ${EndIf}
      MessageBox MB_OK|MB_ICONSTOP "安装器当前处于受限的低完整性权限。请下载安装 X-Flow-Setup 安装包，或将文件复制到桌面后重试。" /SD IDOK
      SetErrorLevel 5
      Quit
    ${EndIf}
    System::Store L
  !endif
!macroend

# 等待旧卸载器 %TEMP%\~nsu.tmp\Un_A.exe 完全退出
!macro XF_WAIT_OLD_UNINSTALLER
  StrCpy $R2 0
  xfWaitOldUninstaller:
    ${nsProcess::FindProcess} "Un_A.exe" $R0
    ${if} $R0 == 0
      ${if} $R2 < 60
        IntOp $R2 $R2 + 1
        Sleep 500
        Goto xfWaitOldUninstaller
      ${endif}
    ${endif}
!macroend

# 复制前确认目标 exe 可写
!macro XF_WAIT_WRITABLE
  CreateDirectory "$INSTDIR"
  StrCpy $R4 0
  xfWaitWritable:
    ClearErrors
    FileOpen $R2 "$INSTDIR\${XF_APP_EXE}" a
    ${if} ${Errors}
      ${if} $R4 < 30
        IntOp $R4 $R4 + 1
        ${nsProcess::KillProcess} "${XF_APP_EXE}" $R3
        Sleep 500
        Goto xfWaitWritable
      ${endif}
    ${else}
      FileClose $R2
    ${endif}
!macroend

!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    !insertmacro XF_WAIT_OLD_UNINSTALLER
  !endif

  ${if} ${isUpdated}
    Sleep 1500
  ${endif}

  ${nsProcess::FindProcess} "${XF_APP_EXE}" $R0
  ${if} $R0 != 0
    Goto xfNotRunning
  ${endif}

  ${ifNot} ${isUpdated}
    MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK xfDoStop
    Quit
  ${endif}

  xfDoStop:
  DetailPrint `Closing running "${PRODUCT_NAME}"...`

  StrCpy $R1 0
  xfKillLoop:
    IntOp $R1 $R1 + 1
    ${nsProcess::KillProcess} "${XF_APP_EXE}" $R3
    Sleep 600

    ${nsProcess::FindProcess} "${XF_APP_EXE}" $R0
    ${if} $R0 != 0
      Goto xfNotRunning
    ${endif}

    ${if} $R1 < 3
      Sleep 1200
      Goto xfKillLoop
    ${endif}

    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY xfKillLoop
    Quit

  xfNotRunning:
  !ifndef BUILD_UNINSTALLER
    !insertmacro XF_WAIT_WRITABLE
  !endif
!macroend
