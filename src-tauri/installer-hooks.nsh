; OpenWithProgids can change the fallback editor if there is no explicit UserChoice.
; Register the application and a separate verb without changing the extension keys.
!define DRAFTN_APP "Software\Classes\Applications\draftn.exe"
!define DRAFTN_TYPES "Software\Classes\SystemFileAssociations"

!macro DraftNRegister EXT
  WriteRegStr HKCU "${DRAFTN_APP}\SupportedTypes" "${EXT}" ""
  WriteRegStr HKCU "${DRAFTN_TYPES}\${EXT}\shell\DraftN.Open" "" "Open with DraftN"
  WriteRegStr HKCU "${DRAFTN_TYPES}\${EXT}\shell\DraftN.Open" "Icon" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr HKCU "${DRAFTN_TYPES}\${EXT}\shell\DraftN.Open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "${DRAFTN_APP}" "FriendlyAppName" "DraftN"
  WriteRegStr HKCU "${DRAFTN_APP}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  !insertmacro DraftNRegister ".md"
  !insertmacro DraftNRegister ".markdown"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ReadRegStr $0 HKCU "${DRAFTN_APP}\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
    DeleteRegKey HKCU "${DRAFTN_TYPES}\.md\shell\DraftN.Open"
    DeleteRegKey HKCU "${DRAFTN_TYPES}\.markdown\shell\DraftN.Open"
    DeleteRegKey HKCU "${DRAFTN_APP}"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
!macroend
