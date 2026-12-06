# 手动安装包 (X-Flow-Setup-*.exe)：声明 highestAvailable，兼容低完整性 Downloads 目录直接双击安装
!macro customHeader
  !ifndef BUILD_UNINSTALLER
    RequestExecutionLevel highest
  !endif
!macroend

!include "${PROJECT_DIR}\build\common-installer.nsh"
