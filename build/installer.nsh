# ---------------------------------------------------------------------------
# X Flow 自定义 NSIS 逻辑
#
# electron-builder 24.13.3 的「关闭正在运行的 App」检查在 per-user 分支里用
#   %SYSTEMROOT%\System32\cmd.exe
# 交给 nsExec::Exec 执行，而 nsExec 不展开环境变量 -> 命令直接失败，
# 于是「App 正在运行」检测不到。升级时旧卸载器无法重命名被占用的
# X Flow.exe，重试 6 次后弹出「X Flow 无法关闭」。
#
# 这里用 nsProcess 插件（DLL，不需要拉起 cmd）做检测和结束，避免杀毒软件
# 拦截安装器派生 cmd.exe；并在复制文件前确认目标文件可写，把「进程已经
# 结束了但文件还被占用」的窗口也等掉。
# ---------------------------------------------------------------------------

!include "nsProcess.nsh"

!define XF_APP_EXE "${APP_EXECUTABLE_FILENAME}"

# Request highestAvailable in the installer manifest (while keeping X Flow.exe itself
# as normal user asInvoker and uninstaller as user). When double-clicked from a
# Low-Integrity Downloads folder in Explorer, Explorer (Medium IL) invokes standard
# Windows UAC elevation directly instead of letting CreateProcess downgrade the
# installer token to Low IL (4096).
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    RequestExecutionLevel highest
  !endif
!macroend

# Defensive fallback: if a standard user or restricted shell still launched the
# installer below Medium IL (< 8192), attempt explicit UAC runas relaunch first.
!macro preInit
  !ifndef BUILD_UNINSTALLER
    System::Store S
    System::Alloc 128
    Pop $0
    StrCpy $3 8192
    StrCmp $0 0 xfCheckedIntegrity
    # Current process token (-4), TokenIntegrityLevel (25), TOKEN_MANDATORY_LABEL.
    System::Call 'advapi32::GetTokenInformation(p -4, i 25, p r0, i 128, *i .r1)i.r2'
    StrCmp $2 0 xfFreeIntegrity
    System::Call '*$0(p .r1)'
    # Mandatory label SIDs have one subauthority: the integrity RID.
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
      MessageBox MB_OK|MB_ICONSTOP "安装器当前处于受限的低完整性权限，且未能完成授权提权。请允许授权提示，或将安装包复制到桌面后重试。" /SD IDOK
      SetErrorLevel 5
      Quit
    ${EndIf}
    System::Store L
  !endif
!macroend

# 用户刚卸载完就双击安装时，旧卸载器还在 %TEMP%\~nsu.tmp\Un_A.exe 里删文件。
# 这时开始复制会撞上它正在删的同一批文件，等它走完再继续。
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

# 复制前确认目标 exe 能写：进程退出后文件可能还有短暂的占用/删除挂起。
!macro XF_WAIT_WRITABLE
  CreateDirectory "$INSTDIR"
  StrCpy $R4 0
  xfWaitWritable:
    ClearErrors
    FileOpen $R2 "$INSTDIR\${XF_APP_EXE}" a
    ${if} ${Errors}
      ${if} $R4 < 30
        IntOp $R4 $R4 + 1
        # 可能又冒出来一个实例（自启/用户手动打开），再收一次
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

  # 自动更新（--updated）时 App 正在退出，先给它一点时间自己走
  ${if} ${isUpdated}
    Sleep 1500
  ${endif}

  ${nsProcess::FindProcess} "${XF_APP_EXE}" $R0
  ${if} $R0 != 0
    Goto xfNotRunning
  ${endif}

  # 手动安装：让用户自己决定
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

    # 结束不掉（例如以管理员身份运行过）：交回用户处理
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY xfKillLoop
    Quit

  xfNotRunning:
  !ifndef BUILD_UNINSTALLER
    !insertmacro XF_WAIT_WRITABLE
  !endif
!macroend
