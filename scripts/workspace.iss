[Setup]
AppId=VeniaminSvin.Workspace
AppName=Workspace
AppVersion={#AppVersion}
AppPublisher=VeniaminSvin
AppPublisherURL=https://github.com/VeniaminSvin/Workspace
DefaultDirName={localappdata}\Programs\VeniaminSvin\Workspace
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
DisableProgramGroupPage=yes
DisableDirPage=yes
UninstallFilesDir={app}\uninstall
UninstallDisplayIcon={app}\Workspace.exe
SetupIconFile=..\resources\icon.ico
OutputDir=..\release\dist
OutputBaseFilename=Workspace-{#AppVersion}-Windows-x64-Setup
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
ChangesAssociations=yes

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "ru"; MessagesFile: "compiler:Languages\Russian.isl"

[Files]
Source: "..\release\dist\Workspace-win32-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\Workspace"; Filename: "{app}\Workspace.exe"

[Run]
Filename: "{app}\Workspace.exe"; Description: "{cm:LaunchProgram,Workspace}"; Flags: postinstall nowait skipifsilent

[CustomMessages]
en.CleanupFailed=Workspace could not remove its file associations (code %1). Some entries may remain. Continue uninstalling anyway?
ru.CleanupFailed=Не удалось удалить привязки файлов Workspace (код %1). В реестре могут остаться записи. Всё равно продолжить удаление?

[Code]
procedure CurUninstallStepChanged(Step: TUninstallStep);
var
  Code: Integer;
begin
  if Step <> usUninstall then Exit;
  if not Exec(ExpandConstant('{app}\resources\WorkspaceAssociations.exe'), 'remove',
              '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
  begin
    Log(Format('Workspace association cleanup failed: %d', [Code]));
    if SuppressibleMsgBox(FmtMessage(CustomMessage('CleanupFailed'), [IntToStr(Code)]),
        mbError, MB_YESNO or MB_DEFBUTTON2, IDNO) <> IDYES then Abort;
  end;
end;
