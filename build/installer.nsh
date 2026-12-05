# ---------------------------------------------------------------------------
# X Flow 自定义 NSIS 逻辑
#
# electron-builder 24.13.3 的「关闭正在运行的 App」检查在 per-user 分支里用
#   %SYSTEMROOT%\System32\cmd.exe
# 交给 nsExec::Exec 执行，而 nsExec 不展开环境变量 -> 命令直接以 "error" 失败，
# 于是「App 正在运行」永远检测不到。升级时旧卸载器无法重命名被占用的
# X Flow.exe，重试 6 次后弹出「X Flow 无法关闭」，安装中止、安装目录被清空。
#
# 这里用 $SYSDIR 重写检测和结束逻辑，installer 与 uninstaller 共用。
# ---------------------------------------------------------------------------

!define XF_APP_EXE "${APP_EXECUTABLE_FILENAME}"

# 当前用户是否还有 X Flow 进程在跑：0 = 有，非 0 = 没有
!macro XF_FIND_APP _RET
  nsExec::Exec `"$SYSDIR\cmd.exe" /S /C ""$SYSDIR\tasklist.exe" /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${XF_APP_EXE}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${XF_APP_EXE}\"""`

  Pop ${_RET}
!macroend

# 强制结束当前用户的 X Flow 进程
!macro XF_KILL_APP
  nsExec::Exec `"$SYSDIR\cmd.exe" /S /C ""$SYSDIR\taskkill.exe" /F /IM "${XF_APP_EXE}" /FI "USERNAME eq %USERNAME%""`

  Pop $R9
!macroend

!macro customCheckAppRunning
  # 用户刚卸载完就双击安装时，旧卸载器还在 %TEMP%\~nsu.tmp\Un_A.exe 里删文件。
  # 这时开始复制会撞上它正在删的同一批文件，弹出「无法关闭」。先等它走完。
  !ifndef BUILD_UNINSTALLER
    StrCpy $R2 0
    xfWaitOldUninstaller:
      nsExec::Exec `"$SYSDIR\cmd.exe" /S /C ""$SYSDIR\tasklist.exe" /FI "IMAGENAME eq Un_A.exe" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"Un_A.exe\"""`

      Pop $R0
      ${if} $R0 == 0
        ${if} $R2 < 60
          IntOp $R2 $R2 + 1
          Sleep 500
          Goto xfWaitOldUninstaller
        ${endif}
      ${endif}
  !endif

  # 自动更新（--updated）时 App 正在退出，先给它一点时间自己走
  ${if} ${isUpdated}
    Sleep 1500
  ${endif}

  StrCpy $R0 1
  !insertmacro XF_FIND_APP $R0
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
    !insertmacro XF_KILL_APP
    Sleep 600

    StrCpy $R0 1
    !insertmacro XF_FIND_APP $R0
    ${if} $R0 != 0
      Goto xfNotRunning
    ${endif}

    ${if} $R1 < 2
      Sleep 1200
      Goto xfKillLoop
    ${endif}

    # 结束不掉（例如以管理员身份运行过）：交回用户处理
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY xfKillLoop
    Quit

  xfNotRunning:
!macroend
