; ===========================================================================
;  P2 · 安装器 v0 (W2-3)  ——  Inno Setup 6 script
;  Scope: per-user install (PrivilegesRequired=lowest) => Inno writes exactly ONE
;  registry key: HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\{AppId}_is1
;  No HKLM, no services, no PATH edits.
;
;  Build:  ISCC.exe ppa.iss        (from p2-deploy/installer)
;  Stage:  the build script fills ..\stage\ with the app tree + node.exe +
;          launcher\ + tools\pyrender\.
; ===========================================================================

#define AppName "dsh-mandate"
#define AppNameEn "Plant Protection Assistant"
#define AppShortName "PPA"
#define AppVer "0.1.1"
#define AppPublisher "dsh-mandate"

[Setup]
; AppId must stay stable across versions, otherwise upgrades leave a second
; uninstall entry behind (the exact "dirty registry" we are trying to avoid).
AppId={{7C4B2E51-9A3D-4E6B-9F27-1D5A0C3E8B64}
AppName={#AppName}
AppVersion={#AppVer}
AppVerName={#AppName} {#AppVer}
AppPublisher={#AppPublisher}
DefaultDirName={localappdata}\{#AppShortName}\app
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=
LicenseFile=
OutputDir=..\dist
OutputBaseFilename=PPA-Setup-{#AppVer}
SetupIconFile=
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UsePreviousAppDir=yes
UninstallDisplayName={#AppName}
UninstallDisplayIcon={app}\node.exe
CloseApplications=no
RestartApplications=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"

[Tasks]
; No optional tasks: a novice never opens the "Select Additional Tasks" page and
; never ticks anything, so the desktop icon is created unconditionally below
; (2026-11-19 — user reinstalled and reported "no desktop shortcut" because the
; icon was there but named in English).

[Files]
; The whole staged app tree. Nothing outside {app} is written by the installer.
Source: "..\stage\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
; Chinese name on purpose: this is what the user looks for on the desktop.
Name: "{group}\{#AppName}"; Filename: "{app}\ppa-launch.cmd"; WorkingDir: "{app}"
Name: "{group}\卸载 {#AppName}"; Filename: "{uninstallexe}"
Name: "{userdesktop}\{#AppName}"; Filename: "{app}\ppa-launch.cmd"; WorkingDir: "{app}"

[Run]
Filename: "{app}\ppa-launch.cmd"; Description: "Launch now"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
; Installer-owned leftovers only. The user's API key (%LOCALAPPDATA%\PPA\config.json)
; lives OUTSIDE {app} on purpose and is NOT deleted here.
; filesandordirs clears the CONTENTS of {app} but leaves the
; directory itself behind as an empty shell; dirifempty removes it when empty.
Type: filesandordirs; Name: "{app}"
Type: dirifempty; Name: "{app}"

[Messages]
; Keep the finish page honest about where the key lives.
FinishedLabel=Setup has finished installing [name].%n%nYour API key is stored in %LOCALAPPDATA%\PPA\config.json and is not touched by uninstall.
