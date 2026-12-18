#define Dist "..\..\dist"
#define Launch 'Filename: "{app}\runtime\node.exe"; Parameters: "--no-warnings=ExperimentalWarning ""{app}\launcher.mjs"""; WorkingDir: "{app}"; IconFilename: "{app}\LeafBook.ico"'

[Setup]
AppId=LeafBook
AppName=LeafBook
AppVersion={#AppVersion}
AppPublisher=LeafBook contributors
AppPublisherURL=https://github.com/Car1sK/leafbook
AppSupportURL=https://github.com/Car1sK/leafbook/issues
AppUpdatesURL=https://github.com/Car1sK/leafbook/releases
VersionInfoVersion={#AppVersion}.0
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DefaultDirName={localappdata}\Programs\LeafBook
DefaultGroupName=LeafBook
RestartApplications=no
WizardStyle=modern
SetupIconFile={#Dist}\art\LeafBook.ico
UninstallDisplayIcon={app}\LeafBook.ico
OutputDir={#Dist}\out
OutputBaseFilename=LeafBook-{#AppVersion}-Windows-x64-Setup
Compression=lzma2
SolidCompression=yes

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#Dist}\payload\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#Dist}\art\LeafBook.ico"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\LeafBook"; {#Launch}
Name: "{userdesktop}\LeafBook"; {#Launch}; Tasks: desktopicon
