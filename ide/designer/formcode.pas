{ Keeps the Pascal code of a form in step with its design, with Lazarus's code tools }
unit FormCode;

{$mode objfpc}{$H+}

interface

uses
  Classes, SysUtils, TypInfo, CodeToolManager, CodeCache, CodeTree, CustomCodeTool, BasicCodeTools, PascalParserTool, EventCodeTool, CodeCompletionTool, LinkScanner, SourceChanger;

type
  ECode = class(Exception);

  TFormCode = class
  private
    FFile: TCodeBuffer;
    FClass: string;
    procedure Check(Done: Boolean; const What: string);
    procedure Failed(E: Exception; const What: string);
  public
    constructor Create(const FileName, Source, AClass: string);
    function Source: string;
    // such as TForm, or '' if the code has no such class
    function Ancestor: string;
    procedure AddField(const AName, AClass, AUnit: string);
    procedure RemoveField(const AName: string);
    procedure RenameField(const AName, NewName, AClass: string);
    procedure RenameForm(const AName, AClass, NewName, NewClass: string);
    procedure RenameMethod(const AName, NewName: string);
    procedure UseUnit(const AUnit: string);
    procedure AddMethod(const AName: string; Info: PTypeInfo);
    function HasMethod(const AName: string; Info: PTypeInfo; out Fits: Boolean): Boolean;
    function Methods(Info: PTypeInfo): TStringArray;
    // Where to write the code of a method, from 1
    procedure FindMethod(const AName: string; out Line, Column: Integer);
    // For the file of a program: creates the form at the start
    procedure CreateForm(const AName, AClass, AUnit: string);
  end;

implementation

type
  { Lazarus's tool also looks in the units that the code uses, for what the class
    inherits. Here those may not be found: the code can use packages that are only
    there when it is built. So this looks at the class itself only. }
  TFormTool = class(TEventsCodeTool)
  public
    procedure OpenClass(const AClass: string);
    procedure ApplyParts(WithBodies: Boolean);
    procedure AddField(const AClass, AName, AType: string);
    procedure AddMethod(const AClass, AName: string; Data: PTypeData);
    function FindMethods(const AClass, AName: string; Data: PTypeData; out Fits: Boolean): TStringArray;
  end;

type
  TParameter = record
    Flags: TParamFlags;
    Name, TypeTitle: string;
  end;
  TParameters = array of TParameter;

function ParametersOf(Data: PTypeData): TParameters;
var
  Place: PByte;
  One: TParameter;
  i: Integer;
begin
  Result := nil;
  Place := @Data^.ParamList[0];
  for i := 1 to Data^.ParamCount do
  begin
    Move(Place^, One.Flags, SizeOf(TParamFlags));
    Inc(Place, SizeOf(TParamFlags));
    One.Name := PShortString(Place)^;
    Inc(Place, Place^ + 1);
    One.TypeTitle := PShortString(Place)^;
    Inc(Place, Place^ + 1);
    // the compiler has some of its own, such as $self
    if (Copy(One.Name, 1, 1) <> '$') and not (pfHidden in One.Flags) then
      Insert(One, Result, Length(Result));
  end;
end;

function ResultOf(Data: PTypeData): string;
var
  Place: PByte;
  i: Integer;
begin
  // it follows the parameters
  Place := @Data^.ParamList[0];
  for i := 1 to Data^.ParamCount do
  begin
    Inc(Place, SizeOf(TParamFlags));
    Inc(Place, Place^ + 1);
    Inc(Place, Place^ + 1);
  end;
  Result := PShortString(Place)^;
end;

// The heading of a method for an event, or only the types of its parameters to compare
function HeadingOf(const AName: string; Data: PTypeData; TypesOnly: Boolean): string;
var
  One: TParameter;
  List: string;
begin
  List := '';
  for One in ParametersOf(Data) do
  begin
    if List <> '' then
      List := List + '; ';
    if not TypesOnly then
    begin
      if pfVar in One.Flags then
        List := List + 'var '
      else if pfConst in One.Flags then
        List := List + 'const '
      else if pfOut in One.Flags then
        List := List + 'out ';
      List := List + One.Name + ': ';
    end;
    if pfArray in One.Flags then
      List := List + 'array of ';
    List := List + One.TypeTitle;
  end;
  if List <> '' then
    List := '(' + List + ')';
  if TypesOnly then
    Result := List
  else if Data^.MethodKind = mkFunction then
    Result := 'function ' + AName + List + ': ' + ResultOf(Data) + ';'
  else
    Result := 'procedure ' + AName + List + ';';
end;

// Casts that don't check: none of these has data of its own
function FormTool: TFormTool;
begin
  Result := TFormTool(CodeToolBoss.CurCodeTool);
end;

procedure TFormTool.OpenClass(const AClass: string);
begin
  BuildTree(lsrImplementationStart);
  CodeCompleteClassNode := FindClassNodeInInterface(AClass, True, False, True);
  CodeCompleteSrcChgCache := CodeToolBoss.SourceChangeCache;
end;

procedure TFormTool.ApplyParts(WithBodies: Boolean);
begin
  if not InsertAllNewClassParts or (WithBodies and not CreateMissingClassProcBodies(False)) or not CodeToolBoss.SourceChangeCache.Apply then
    raise ECode.Create('the class can''t be changed');
end;

procedure TFormTool.AddField(const AClass, AName, AType: string);
begin
  CodeToolBoss.SourceChangeCache.Clear;
  OpenClass(AClass);
  try
    AddClassInsertion(UpperCase(AName), AName + ': ' + AType + ';', AName, ncpPublishedVars);
    ApplyParts(False);
  finally
    FreeClassInsertionList;
  end;
end;

procedure TFormTool.AddMethod(const AClass, AName: string; Data: PTypeData);
begin
  CodeToolBoss.SourceChangeCache.Clear;
  BuildTree(lsrEnd);
  CodeCompleteClassNode := FindClassNodeInInterface(AClass, True, False, True);
  CodeCompleteSrcChgCache := CodeToolBoss.SourceChangeCache;
  try
    AddClassInsertion(UpperCase(AName + HeadingOf('', Data, True)) + ';', HeadingOf(AName, Data, False), AName, ncpPublishedProcs);
    ApplyParts(True);
  finally
    FreeClassInsertionList;
  end;
end;

{ The methods with this name, or with these parameters if the name is empty }
function TFormTool.FindMethods(const AClass, AName: string; Data: PTypeData; out Fits: Boolean): TStringArray;
const
  Shape = [phpWithoutClassName, phpWithoutName, phpInUpperCase];
var
  Section, Node: TCodeTreeNode;
  Title: string;
  Same: Boolean;
begin
  Result := nil;
  Fits := False;
  OpenClass(AClass);
  Section := CodeCompleteClassNode.FirstChild;
  while Section <> nil do
  begin
    Node := Section.FirstChild;
    while Node <> nil do
    begin
      if Node.Desc = ctnProcedure then
      begin
        Title := ExtractProcName(Node, [phpWithoutClassName]);
        Same := CompareText(StringReplace(ExtractProcHead(Node, Shape), ' ', '', [rfReplaceAll]),
          StringReplace(HeadingOf('', Data, True), ' ', '', [rfReplaceAll]) + ';') = 0;
        if (AName = '') and Same or (AName <> '') and SameText(AName, Title) then
        begin
          Insert(Title, Result, Length(Result));
          Fits := Fits or Same;
        end;
      end;
      Node := Node.NextBrother;
    end;
    Section := Section.NextBrother;
  end;
end;

{ TFormCode }

constructor TFormCode.Create(const FileName, Source, AClass: string);
begin
  FClass := AClass;
  FFile := CodeToolBoss.LoadFile(FileName, False, False);
  if FFile = nil then
    FFile := CodeToolBoss.CreateFile(FileName);
  if FFile = nil then
    raise ECode.Create('Can''t work on ' + FileName);
  FFile.Source := Source;
  // no comment with the name above the class
  CodeToolBoss.SourceChangeCache.BeautifyCodeOptions.ClassHeaderComments := False;
end;

procedure TFormCode.Check(Done: Boolean; const What: string);
var
  Reason: string;
begin
  if Done then
    Exit;
  Reason := CodeToolBoss.ErrorMessage;
  if Reason = '' then
    raise ECode.Create(What);
  if CodeToolBoss.ErrorLine > 0 then
    Reason := Format('line %d: %s', [CodeToolBoss.ErrorLine, Reason]);
  raise ECode.CreateFmt('%s (%s)', [What, Reason]);
end;

function TFormCode.Source: string;
begin
  Result := FFile.Source;
end;

function TFormCode.Ancestor: string;
begin
  // this one only looks at the text
  Result := FindClassAncestorName(FFile.Source, FClass);
end;

procedure TFormCode.Failed(E: Exception; const What: string);
begin
  CodeToolBoss.SourceChangeCache.Clear;
  if E is ECodeToolError then
    with ECodeToolError(E).Sender.ErrorPosition do
      if Y > 0 then
        raise ECode.CreateFmt('%s (line %d: %s)', [What, Y, E.Message]);
  raise ECode.CreateFmt('%s (%s)', [What, E.Message]);
end;

procedure TFormCode.UseUnit(const AUnit: string);
begin
  if AUnit <> '' then
    Check(CodeToolBoss.AddUnitToMainUsesSection(FFile, AUnit, ''), 'Can''t add ' + AUnit + ' to the units that the code uses');
end;

procedure TFormCode.AddField(const AName, AClass, AUnit: string);
begin
  if not CodeToolBoss.PublishedVariableExists(FFile, FClass, AName, True) then
  begin
    Check(CodeToolBoss.InitCurCodeTool(FFile), 'Can''t read the code');
    try
      FormTool.AddField(FClass, AName, AClass);
    except
      on E: Exception do
        Failed(E, Format('Can''t add %s to %s in the code', [AName, FClass]));
    end;
  end;
  UseUnit(AUnit);
end;

procedure TFormCode.RemoveField(const AName: string);
begin
  if CodeToolBoss.PublishedVariableExists(FFile, FClass, AName, True) then
    Check(CodeToolBoss.RemovePublishedVariable(FFile, FClass, AName, True), Format('Can''t remove %s from %s in the code', [AName, FClass]));
end;

procedure TFormCode.RenameField(const AName, NewName, AClass: string);
begin
  if CodeToolBoss.PublishedVariableExists(FFile, FClass, AName, True) then
    Check(CodeToolBoss.RenamePublishedVariable(FFile, FClass, AName, NewName, AClass, True), Format('Can''t rename %s in the code', [AName]))
  else
    AddField(NewName, AClass, '');
end;

procedure TFormCode.RenameForm(const AName, AClass, NewName, NewClass: string);
begin
  Check(CodeToolBoss.RenameForm(FFile, AName, AClass, NewName, NewClass), Format('Can''t rename %s in the code', [AName]));
  FClass := NewClass;
end;

procedure TFormCode.RenameMethod(const AName, NewName: string);
begin
  Check(CodeToolBoss.RenamePublishedMethod(FFile, FClass, AName, NewName), Format('Can''t rename %s in the code', [AName]));
end;

// The units of types that events have as parameters, apart from those of every form
function UnitOfType(const AType: string): string;
const
  Known: array[0..13, 0..1] of string = (
    ('TShiftState', 'Classes'), ('TMouseButton', 'Controls'), ('TDragObject', 'Controls'), ('TDragState', 'Controls'), ('TDragDockObject', 'Controls'),
    ('TCloseAction', 'Forms'), ('TUTF8Char', 'LCLType'), ('TCanvas', 'Graphics'), ('TGridDrawState', 'Grids'), ('TOwnerDrawState', 'StdCtrls'),
    ('TTreeNode', 'ComCtrls'), ('TListItem', 'ComCtrls'), ('TBasicAction', 'Classes'), ('TCustomDrawState', 'ComCtrls'));
var
  i: Integer;
begin
  Result := '';
  for i := 0 to High(Known) do
    if SameText(Known[i, 0], AType) then
      Result := Known[i, 1];
end;

procedure TFormCode.AddMethod(const AName: string; Info: PTypeInfo);
var
  Data: PTypeData;
  One: TParameter;
  Line, Column, Position: Integer;
begin
  Data := GetTypeData(Info);
  Check(CodeToolBoss.InitCurCodeTool(FFile), 'Can''t read the code');
  try
    FormTool.AddMethod(FClass, AName, Data);
  except
    on E: Exception do
      Failed(E, Format('Can''t add %s to %s in the code', [AName, FClass]));
  end;
  for One in ParametersOf(Data) do
    UseUnit(UnitOfType(One.TypeTitle));
  // the place to write in is an empty line
  FindMethod(AName, Line, Column);
  FFile.LineColToPosition(Line, 1, Position);
  if (Position > 0) and (Position <= FFile.SourceLength) and (FFile.Source[Position] in [#10, #13]) then
    FFile.Insert(Position, '  ');
end;

function TFormCode.HasMethod(const AName: string; Info: PTypeInfo; out Fits: Boolean): Boolean;
begin
  Result := False;
  Check(CodeToolBoss.InitCurCodeTool(FFile), 'Can''t read the code');
  try
    Result := Length(FormTool.FindMethods(FClass, AName, GetTypeData(Info), Fits)) > 0;
  except
    on E: Exception do
      Failed(E, 'Can''t read the code');
  end;
end;

function TFormCode.Methods(Info: PTypeInfo): TStringArray;
var
  Fits: Boolean;
begin
  Result := nil;
  Check(CodeToolBoss.InitCurCodeTool(FFile), 'Can''t read the code');
  try
    Result := FormTool.FindMethods(FClass, '', GetTypeData(Info), Fits);
  except
    on E: Exception do
      Failed(E, 'Can''t read the code');
  end;
end;

procedure TFormCode.FindMethod(const AName: string; out Line, Column: Integer);
var
  Found: TCodeBuffer;
  Top, First, Last: Integer;
begin
  Check(CodeToolBoss.JumpToPublishedMethodBody(FFile, FClass, AName, Found, Column, Line, Top, First, Last), Format('Can''t find %s in the code', [AName]));
end;

procedure TFormCode.CreateForm(const AName, AClass, AUnit: string);
begin
  UseUnit(AUnit);
  Check(CodeToolBoss.AddCreateFormStatement(FFile, AClass, AName), Format('Can''t add %s to the program', [AName]));
end;

end.
