; Inno Setup script for Pier (栈桥) Windows 11 single-app installer
; Usage (on Windows with Inno Setup 6 installed):
;   iscc packaging\windows\pier.iss

#define MyAppName "Pier"
#define MyAppDisplayName "Pier (栈桥)"
#define MyAppVersion "0.2.0"
#define MyAppPublisher "Pier"
#define MyAppExeName "pier.exe"

[Setup]
AppId={{8D62C390-4A4D-4F0F-9D7A-5F31C72E19A1}
AppName={#MyAppDisplayName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\Programs\{#MyAppName}
DefaultGroupName={#MyAppDisplayName}
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
OutputDir=..\..\bin
OutputBaseFilename=Pier-Setup-{#MyAppVersion}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
UninstallDisplayIcon={app}\{#MyAppExeName}

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式 (Create a desktop shortcut)"; GroupDescription: "快捷方式:"; Flags: unchecked

[Files]
Source: "..\..\bin\pier.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#MyAppDisplayName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyAppDisplayName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "立即启动 {#MyAppDisplayName}"; Flags: nowait postinstall skipifsilent
