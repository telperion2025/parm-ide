{ The part of the form designer that works on the form itself. The editor starts
  one of these for each form that is open, and shows what it says.

  It reads requests and writes answers, each a line of JSON:
    {"id":1,"method":"load","lfm":"object Form1: TForm1 ..."}
    {"id":1,"result":{...}}  or  {"id":1,"error":"..."}

  A change gives the new text of the form file, and of the Pascal code if that came
  with the request. It doesn't write files itself: that is for the editor to do, so
  that undo works. If anything fails, form and code stay as they were.

  This program is licensed under the GPL, version 2 or later, as the parts of
  Lazarus are that it is made of. See CREDITS.md. None of it goes into the programs
  that people make with it. }
program FormDesigner;

{$mode objfpc}{$H+}

uses
  {$ifdef unix}cthreads, BaseUnix,{$endif}
  Interfaces, Classes, SysUtils, TypInfo, base64, fpjson, jsonparser, Forms, Controls, Graphics, LCLType, ComCtrls,
  FormText, FormModel, FormPicture, FormCode;

type
  TLineReader = class(TThread)
  private
    FLine: string;
    procedure Pass;
  protected
    procedure Execute; override;
  end;

  TDesigner = class
  private
    FModel: TFormModel;
    FFile, FSource, FAncestor: string; // the code that came with the request
    procedure ShowError(Sender: TObject; E: Exception);
    procedure TakeCode(Request: TJSONObject);
    function CodeOf(const AClass: string): TFormCode;
    function Icon(const AClass: string): string;
    function PaletteJson: TJSONArray;
    procedure AddState(Answer: TJSONObject);
    procedure MatchCode(Before, After: TFormNode);
    procedure Load(Request: TJSONObject);
    procedure Change(const Method: string; Request, Answer: TJSONObject);
    procedure ChangeEvent(Request, Answer: TJSONObject);
    function EventMethods(Request: TJSONObject): TJSONArray;
    procedure AddFormToProgram(Request, Answer: TJSONObject);
  public
    constructor Create;
    destructor Destroy; override;
    function Handle(const Line: string): string;
  end;

var
  Output: THandle;
  Designer: TDesigner;

procedure Send(const Line: string);
var
  Done, Count: Integer;
  Text: string;
begin
  Text := Line + #10;
  Done := 0;
  while Done < Length(Text) do
  begin
    Count := FileWrite(Output, Text[Done + 1], Length(Text) - Done);
    if Count <= 0 then
      FpExit(1);
    Inc(Done, Count);
  end;
end;

{ TLineReader }

procedure TLineReader.Pass;
begin
  Send(Designer.Handle(FLine));
end;

procedure TLineReader.Execute;
var
  Input: TextFile;
begin
  AssignFile(Input, '');
  Reset(Input);
  while not Eof(Input) do
  begin
    ReadLn(Input, FLine);
    if FLine <> '' then
      Synchronize(@Pass);
  end;
  // the editor has gone, and nothing here needs an orderly end
  FpExit(0);
end;

{ TDesigner }

constructor TDesigner.Create;
begin
  Application.OnException := @ShowError;
  FModel := TFormModel.Create;
end;

destructor TDesigner.Destroy;
begin
  FModel.Free;
  inherited Destroy;
end;

{ Without this, Lazarus's library would show a message box that nobody sees }
procedure TDesigner.ShowError(Sender: TObject; E: Exception);
begin
  WriteLn(StdErr, E.ClassName, ' ', E.Message);
  Flush(StdErr);
end;

function TDesigner.Icon(const AClass: string): string;
var
  Stream: TResourceStream;
  Data: TStringStream;
  Name: string;
begin
  Name := UpperCase(AClass) + '_150';
  if FindResource(HInstance, PChar(Name), RT_RCDATA) = 0 then
    Exit('');
  Stream := TResourceStream.Create(HInstance, Name, RT_RCDATA);
  Data := TStringStream.Create('');
  try
    Data.CopyFrom(Stream, 0);
    Result := EncodeStringBase64(Data.DataString);
  finally
    Data.Free;
    Stream.Free;
  end;
end;

function TDesigner.PaletteJson: TJSONArray;
var
  i: Integer;
begin
  Result := TJSONArray.Create;
  for i := 0 to High(Palette) do
    Result.Add(TJSONObject.Create([
      'page', Palette[i].Page, 'class', string(Palette[i].ComponentClass.ClassName),
      'hidden', not Palette[i].ComponentClass.InheritsFrom(TControl), 'icon', Icon(Palette[i].ComponentClass.ClassName)]));
end;

procedure TDesigner.AddState(Answer: TJSONObject);
var
  Picture: TBytes;
  Scale: Double;
  Text: string;
  i: Integer;
  Warnings: TJSONArray;
begin
  if FModel.Root = nil then
    raise EDesign.Create('No form is open');
  if FModel.Root is TWinControl then
  begin
    if not FModel.Host.Visible then
    begin
      HideWindow(FModel.Host);
      FModel.Host.Show;
      HideWindow(FModel.Host);
    end;
    Application.ProcessMessages;
    Picture := DrawForm(TWinControl(FModel.Root), Scale);
    SetString(Text, PChar(@Picture[0]), Length(Picture));
    Answer.Add('image', EncodeStringBase64(Text));
    Answer.Add('scale', Scale);
  end;
  Answer.Add('tree', FModel.Tree);
  Answer.Add('lfm', FModel.Text);
  Warnings := TJSONArray.Create;
  Answer.Add('warnings', Warnings);
  for i := 0 to FModel.Warnings.Count - 1 do
    Warnings.Add(FModel.Warnings[i]);
  if FFile <> '' then
    Answer.Add('code', FSource);
end;

procedure TDesigner.TakeCode(Request: TJSONObject);
begin
  FFile := Request.Get('file', '');
  FSource := Request.Get('code', '');
end;

function TDesigner.CodeOf(const AClass: string): TFormCode;
begin
  if FFile = '' then
    raise EDesign.Create('This form has no Pascal unit beside it');
  Result := TFormCode.Create(FFile, FSource, AClass);
end;

{ The components that the class of the form has a field for, as name=class }
procedure Collect(Node: TFormNode; List: TStrings);
var
  i: Integer;
begin
  for i := 0 to Node.Count - 1 do
  begin
    if Node[i].Name <> '' then
      List.Add(Node[i].Name + '=' + Node[i].ClassTitle);
    if Node[i].Kind <> 'inline' then
      Collect(Node[i], List);
  end;
end;

{ Adds and removes fields in the code for the components that came and went }
procedure TDesigner.MatchCode(Before, After: TFormNode);
var
  Were, Are: TStringList;
  Code: TFormCode;
  i: Integer;
  Kind: TPersistentClass;
  InUnit: string;
begin
  if (FFile = '') or (Before = nil) then
    Exit;
  Were := TStringList.Create;
  Are := TStringList.Create;
  Code := nil;
  try
    Collect(Before, Were);
    Collect(After, Are);
    for i := 0 to Were.Count - 1 do
      if Are.IndexOf(Were[i]) < 0 then
      begin
        if Code = nil then
          Code := CodeOf(After.ClassTitle);
        Code.RemoveField(Were.Names[i]);
      end;
    for i := 0 to Are.Count - 1 do
      if Were.IndexOf(Are[i]) < 0 then
      begin
        if Code = nil then
          Code := CodeOf(After.ClassTitle);
        Kind := GetClass(Are.ValueFromIndex[i]);
        InUnit := '';
        if Kind <> nil then
          InUnit := Kind.UnitName;
        Code.AddField(Are.Names[i], Are.ValueFromIndex[i], InUnit);
      end;
    if Code <> nil then
      FSource := Code.Source;
  finally
    Code.Free;
    Were.Free;
    Are.Free;
  end;
end;

procedure TDesigner.Load(Request: TJSONObject);
var
  Before, Now: TFormNode;
  Code: TFormCode;
begin
  Before := nil;
  // after an undo, the code has to follow
  if Request.Get('follow', False) and (FModel.Doc <> nil) then
    Before := FModel.Doc.Clone;
  try
    Now := ParseForm(Request.Strings['lfm']);
    try
      FAncestor := '';
      if FFile <> '' then
      begin
        Code := CodeOf(Now.ClassTitle);
        try
          FAncestor := Code.Ancestor;
        finally
          Code.Free;
        end;
      end;
    finally
      Now.Free;
    end;
    FModel.Load(Request.Strings['lfm'], FAncestor);
    if Before <> nil then
      try
        MatchCode(Before, FModel.Doc);
      except
        // the code is being edited, and can be anything
        on E: ECode do
          FModel.Warnings.Add(E.Message);
      end;
  finally
    Before.Free;
  end;
end;

procedure TDesigner.ChangeEvent(Request, Answer: TJSONObject);
var
  Names: TJSONArray;
  Method, Path: string;
  Info: PTypeInfo;
  Code: TFormCode;
  Fits: Boolean;
  Line, Column: Integer;
  Jump: TJSONObject;
begin
  Names := Request.Arrays['names'];
  Path := Request.Get('path', '');
  if Path = '' then
    Path := FModel.UsualEvent(Names.Strings[0]);
  FModel.EventInfo(Names.Strings[0], Path, Method, Info);
  if Request.Find('value') <> nil then
    Method := Request.Strings['value'];
  if Method = '' then
  begin
    FModel.SetEvent(Names, Path, '');
    Exit;
  end;
  if not IsValidIdent(Method) then
    raise EDesign.CreateFmt('"%s" can''t be the name of a method', [Method]);
  Code := CodeOf(FModel.Doc.ClassTitle);
  try
    if not Code.HasMethod(Method, Info, Fits) then
      Code.AddMethod(Method, Info)
    else if not Fits then
      raise EDesign.CreateFmt('%s has other parameters than this event', [Method]);
    Code.FindMethod(Method, Line, Column);
    FSource := Code.Source;
  finally
    Code.Free;
  end;
  FModel.SetEvent(Names, Path, Method);
  Jump := TJSONObject.Create(['line', Line, 'column', Column]);
  Answer.Add('jump', Jump);
end;

function TDesigner.EventMethods(Request: TJSONObject): TJSONArray;
var
  Title, Name: string;
  Info: PTypeInfo;
  Code: TFormCode;
begin
  FModel.EventInfo(Request.Arrays['names'].Strings[0], Request.Strings['path'], Title, Info);
  Result := TJSONArray.Create;
  Code := CodeOf(FModel.Doc.ClassTitle);
  try
    for Name in Code.Methods(Info) do
      Result.Add(Name);
  finally
    Code.Free;
  end;
end;

procedure TDesigner.AddFormToProgram(Request, Answer: TJSONObject);
var
  Code: TFormCode;
begin
  Code := CodeOf('');
  try
    Code.CreateForm(Request.Strings['name'], Request.Strings['class'], Request.Strings['unit']);
    Answer.Add('code', Code.Source);
  finally
    Code.Free;
  end;
end;

procedure TDesigner.Change(const Method: string; Request, Answer: TJSONObject);
var
  Before: TFormNode;
  OldText, OldSource, OldName, OldClass: string;
  Names, Chosen: TJSONArray;
  Code: TFormCode;
  Added: TStringList;
  i: Integer;
  Renaming: Boolean;
  Size: TPoint;
begin
  Before := FModel.Doc.Clone;
  OldText := FModel.Text;
  OldSource := FSource;
  Names := Request.Get('names', TJSONArray(nil));
  Chosen := TJSONArray.Create;
  Added := TStringList.Create;
  Renaming := False;
  Size := Point(0, 0);
  if (FModel.Root is TWinControl) and ((Method = 'add') or (Method = 'delete') or (Method = 'paste')) then
    Size := TWinControl(FModel.Root).ClientRect.BottomRight;
  try
    try
      case Method of
        'bounds': FModel.SetBounds(Request.Arrays['items']);
        'set':
          begin
            Renaming := (Names.Count = 1) and SameText(Request.Strings['path'], 'Name');
            if Renaming then
            begin
              OldName := FModel.Component(Names.Strings[0]).Name;
              OldClass := FModel.Doc.ClassTitle;
              FModel.Rename(OldName, Request.Strings['value']);
              if FFile <> '' then
              begin
                Code := CodeOf(OldClass);
                try
                  if OldName = Before.Name then
                    Code.RenameForm(OldName, OldClass, FModel.Doc.Name, FModel.Doc.ClassTitle)
                  else
                    Code.RenameField(OldName, Request.Strings['value'], Before.Find(OldName).ClassTitle);
                  FSource := Code.Source;
                finally
                  Code.Free;
                end;
              end;
              Chosen.Add(Request.Strings['value']);
            end
            else
              FModel.SetProperty(Names, Request.Strings['path'], Request.Strings['value']);
          end;
        'picture': FModel.SetPicture(Names, Request.Strings['path'], Request.Strings['value']);
        'collection': FModel.ChangeCollection(Names, Request.Strings['path'], Request.Strings['action'], Request.Get('index', 0));
        'event': ChangeEvent(Request, Answer);
        'add': Chosen.Add(FModel.AddNew(Request.Strings['class'], Request.Strings['parent'], Request.Get('x', 0), Request.Get('y', 0), Request.Get('w', 0), Request.Get('h', 0)).Name);
        'delete': FModel.Delete(Names);
        'order': FModel.Order(Names, Request.Get('front', True));
        'move': FModel.MoveItem(Names.Strings[0], Request.Get('step', 1));
        'page': FModel.ShowPage(Names.Strings[0], Request.Get('x', 0), Request.Get('y', 0));
        'paste':
          begin
            FModel.Paste(Request.Strings['text'], Request.Strings['parent'], Request.Get('offset', 0), Added);
            // the outer ones are selected
            for i := 0 to Added.Count - 1 do
              if Added.IndexOfName(FModel.Doc.ParentOf(FModel.Doc.Find(Added.Names[i])).Name) < 0 then
                Chosen.Add(Added.Names[i]);
          end;
      else
        raise EDesign.Create('Unknown request ' + Method);
      end;
      Application.ProcessMessages;
      FModel.KeepSize(Size.X, Size.Y);
      FModel.Commit;
      if not Renaming then
        MatchCode(Before, FModel.Doc);
    except
      // put everything back
      FModel.Load(OldText, FAncestor);
      FSource := OldSource;
      raise;
    end;
    if Chosen.Count > 0 then
      Answer.Add('select', Chosen.Clone);
  finally
    Added.Free;
    Chosen.Free;
    Before.Free;
  end;
  AddState(Answer);
end;

function TDesigner.Handle(const Line: string): string;
var
  Request, Reply, Answer: TJSONObject;
  Method: string;
begin
  Reply := TJSONObject.Create;
  Request := nil;
  Answer := TJSONObject.Create;
  try
    try
      Request := GetJSON(Line) as TJSONObject;
      Reply.Add('id', Request.Get('id', 0));
      Method := Request.Strings['method'];
      TakeCode(Request);
      case Method of
        'palette': Answer.Add('items', PaletteJson);
        'load':
          begin
            Load(Request);
            AddState(Answer);
          end;
        'state': AddState(Answer);
        'props': Answer.Add('items', FModel.Properties(Request.Arrays['names']));
        'values': Answer.Add('items', FModel.PropertyValues(Request.Arrays['names'], Request.Strings['path']));
        'methods': Answer.Add('items', EventMethods(Request));
        'copy': Answer.Add('text', FModel.CopyText(Request.Arrays['names']));
        'createForm': AddFormToProgram(Request, Answer);
      else
        Change(Method, Request, Answer);
      end;
      Reply.Add('result', Answer);
      Answer := nil;
    except
      on E: Exception do
      begin
        // what goes wrong in the design itself is no surprise, the rest is
        if not ((E is EDesign) or (E is ECode) or (E is EFormText)) then
        begin
          WriteLn(StdErr, E.ClassName, ' ', E.Message);
          DumpExceptionBackTrace(StdErr);
          Flush(StdErr);
        end;
        Reply.Add('error', E.Message);
      end;
    end;
    Result := Reply.AsJSON;
  finally
    Answer.Free;
    Request.Free;
    Reply.Free;
  end;
end;

// the pictures of the palette, from Lazarus
{$R components_images.res}

begin
  // Lazarus's libraries write their remarks to the standard output. Only answers belong there.
  Output := FpDup(1);
  FpDup2(2, 1);
  RequireDerivedFormResource := False;
  Application.Title := 'PARMA Form Designer';
  Application.Initialize;
  StayHidden;
  RegisterControls;
  Designer := TDesigner.Create;
  TLineReader.Create(False).FreeOnTerminate := True;
  Application.Run;
end.
