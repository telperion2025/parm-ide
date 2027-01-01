{ Form files (.lfm) as text: a tree of objects, each with its properties as they
  are written in the file.

  The designer never writes a whole form from scratch. It compares how the form
  was written before and after a change, and makes only that change in the file.
  So what it doesn't know, such as controls from other packages, stays as it is. }
unit FormText;

{$mode objfpc}{$H+}

interface

uses
  Classes, SysUtils, Contnrs;

type
  EFormText = class(Exception);

  TFormProperty = record
    Name: string;
    // the lines as written, without the indentation of the first line
    Text: string;
  end;

  TFormNode = class
  private
    FChildren: TFPObjectList;
    // for MergeForm
    FWere: TFPObjectList;
    FPlaced: Boolean;
    function GetChild(Index: Integer): TFormNode;
    function GetCount: Integer;
  public
    Kind: string;   // object, inherited or inline
    Name: string;
    ClassText: string; // the class, with a position such as [1] if there is one
    Props: array of TFormProperty;
    constructor Create;
    destructor Destroy; override;
    function ClassTitle: string;
    function IndexOfProp(const AName: string): Integer;
    function Prop(const AName: string): string; // the value, or '' if it isn't there
    procedure SetProp(const AName, Value: string);
    procedure SetPropText(const AName, AText: string);
    procedure DeleteProp(const AName: string);
    procedure Add(Node: TFormNode);
    function Extract(Node: TFormNode): TFormNode;
    function Find(const AName: string): TFormNode; // this one or one inside it
    function ParentOf(Node: TFormNode): TFormNode;
    function Clone: TFormNode;
    function AsText(const Indent: string = ''): string;
    property Count: Integer read GetCount;
    property Children[Index: Integer]: TFormNode read GetChild; default;
  end;

function ParseForm(const Source: string): TFormNode;
// Several objects after each other, as on the clipboard. The caller frees the list and the nodes.
function ParseObjects(const Source: string): TFPObjectList;
// Makes the changes from Before to After in Doc. An object that was given another
// name has to have that name in Before and Doc already.
procedure MergeForm(Doc, Before, After: TFormNode);
function QuoteFormString(const S: string): string;

implementation

constructor TFormNode.Create;
begin
  FChildren := TFPObjectList.Create(True);
  Kind := 'object';
end;

destructor TFormNode.Destroy;
begin
  FChildren.Free;
  inherited Destroy;
end;

function TFormNode.GetChild(Index: Integer): TFormNode;
begin
  Result := TFormNode(FChildren[Index]);
end;

function TFormNode.GetCount: Integer;
begin
  Result := FChildren.Count;
end;

function TFormNode.ClassTitle: string;
var
  p: Integer;
begin
  Result := ClassText;
  p := Pos('[', Result);
  if p > 0 then
    Result := Trim(Copy(Result, 1, p - 1));
end;

function TFormNode.IndexOfProp(const AName: string): Integer;
begin
  for Result := 0 to High(Props) do
    if SameText(Props[Result].Name, AName) then
      Exit;
  Result := -1;
end;

function TFormNode.Prop(const AName: string): string;
var
  i: Integer;
begin
  i := IndexOfProp(AName);
  if i < 0 then
    Exit('');
  Result := Props[i].Text;
  Result := Trim(Copy(Result, Pos('=', Result) + 1, MaxInt));
end;

procedure TFormNode.SetProp(const AName, Value: string);
begin
  SetPropText(AName, AName + ' = ' + Value);
end;

procedure TFormNode.SetPropText(const AName, AText: string);
var
  i: Integer;
begin
  i := IndexOfProp(AName);
  if i < 0 then
  begin
    i := Length(Props);
    SetLength(Props, i + 1);
  end;
  Props[i].Name := AName;
  Props[i].Text := AText;
end;

procedure TFormNode.DeleteProp(const AName: string);
var
  i: Integer;
begin
  i := IndexOfProp(AName);
  if i < 0 then
    Exit;
  for i := i to High(Props) - 1 do
    Props[i] := Props[i + 1];
  SetLength(Props, Length(Props) - 1);
end;

procedure TFormNode.Add(Node: TFormNode);
begin
  FChildren.Add(Node);
end;

function TFormNode.Extract(Node: TFormNode): TFormNode;
begin
  Result := TFormNode(FChildren.Extract(Node));
end;

function TFormNode.Find(const AName: string): TFormNode;
var
  i: Integer;
begin
  if AName = '' then
    Exit(nil);
  if SameText(Name, AName) then
    Exit(Self);
  // the names inside a frame are its own
  if Kind = 'inline' then
    Exit(nil);
  for i := 0 to Count - 1 do
  begin
    Result := Children[i].Find(AName);
    if Result <> nil then
      Exit;
  end;
  Result := nil;
end;

function TFormNode.ParentOf(Node: TFormNode): TFormNode;
var
  i: Integer;
begin
  if FChildren.IndexOf(Node) >= 0 then
    Exit(Self);
  for i := 0 to Count - 1 do
  begin
    Result := Children[i].ParentOf(Node);
    if Result <> nil then
      Exit;
  end;
  Result := nil;
end;

function TFormNode.Clone: TFormNode;
var
  i: Integer;
begin
  Result := TFormNode.Create;
  Result.Kind := Kind;
  Result.Name := Name;
  Result.ClassText := ClassText;
  Result.Props := Copy(Props);
  for i := 0 to Count - 1 do
    Result.Add(Children[i].Clone);
end;

function Indented(const S, Indent: string): string;
var
  Lines: TStringList;
  i: Integer;
begin
  Lines := TStringList.Create;
  try
    Lines.Text := S;
    Result := '';
    for i := 0 to Lines.Count - 1 do
      Result := Result + Indent + Lines[i] + #10;
  finally
    Lines.Free;
  end;
end;

function TFormNode.AsText(const Indent: string): string;
var
  i: Integer;
begin
  Result := Indent + Kind + ' ';
  if Name <> '' then
    Result := Result + Name + ': ';
  Result := Result + ClassText + #10;
  for i := 0 to High(Props) do
    Result := Result + Indented(Props[i].Text, Indent + '  ');
  for i := 0 to Count - 1 do
    Result := Result + Children[i].AsText(Indent + '  ');
  Result := Result + Indent + 'end'#10;
end;

type
  { Goes through the lines of a form file }
  TFormParser = class
  private
    FLines: TStringList;
    FLine: Integer;
    procedure Error(const Message: string);
    function IsObject(const S: string): Boolean;
    function ReadProperty: TFormProperty;
    procedure SkipEmpty;
  public
    constructor Create(const Source: string);
    destructor Destroy; override;
    function AtEnd: Boolean;
    function ReadObject: TFormNode;
  end;

constructor TFormParser.Create(const Source: string);
begin
  FLines := TStringList.Create;
  FLines.Text := Source;
  // a byte order mark
  if (FLines.Count > 0) and (Copy(FLines[0], 1, 3) = #$EF#$BB#$BF) then
    FLines[0] := Copy(FLines[0], 4, MaxInt);
end;

destructor TFormParser.Destroy;
begin
  FLines.Free;
  inherited Destroy;
end;

procedure TFormParser.Error(const Message: string);
begin
  raise EFormText.CreateFmt('Line %d of the form file: %s', [FLine + 1, Message]);
end;

procedure TFormParser.SkipEmpty;
begin
  while (FLine < FLines.Count) and (Trim(FLines[FLine]) = '') do
    Inc(FLine);
end;

function TFormParser.AtEnd: Boolean;
begin
  SkipEmpty;
  Result := FLine >= FLines.Count;
end;

function FirstWord(const S: string): string;
var
  i: Integer;
begin
  i := 1;
  while (i <= Length(S)) and (S[i] > ' ') do
    Inc(i);
  Result := LowerCase(Copy(S, 1, i - 1));
end;

function TFormParser.IsObject(const S: string): Boolean;
begin
  case FirstWord(S) of
    // 'Object = ...' would be a property
    'object', 'inherited', 'inline': Result := Copy(TrimLeft(Copy(S, Length(FirstWord(S)) + 1, MaxInt)), 1, 1) <> '=';
  else
    Result := False;
  end;
end;

{ A value ends with its line, unless that line leaves a list or a string open. }
function TFormParser.ReadProperty: TFormProperty;
var
  Line, Plain: string;
  Depth, Indent, p, i: Integer;
  Quoted: Boolean;
begin
  Line := FLines[FLine];
  Indent := Length(Line) - Length(TrimLeft(Line));
  p := Pos('=', Line);
  if p = 0 then
    Error('"' + Trim(Line) + '" isn''t a property');
  Result.Name := Trim(Copy(Line, 1, p - 1));
  Result.Text := '';
  Depth := 0;
  repeat
    if FLine >= FLines.Count then
      Error('the value of ' + Result.Name + ' has no end');
    Line := FLines[FLine];
    // keep how the lines stand to the first one
    i := 1;
    while (i <= Indent) and (i <= Length(Line)) and (Line[i] = ' ') do
      Inc(i);
    Line := Copy(Line, i, MaxInt);
    if Result.Text <> '' then
      Result.Text := Result.Text + #10;
    Result.Text := Result.Text + Line;
    Plain := '';
    Quoted := False;
    for i := 1 to Length(Line) do
      if Line[i] = '''' then
      begin
        Quoted := not Quoted;
        Plain := Plain + '''';
      end
      else if not Quoted then
      begin
        case Line[i] of
          '(', '{', '<': Inc(Depth);
          ')', '}', '>': Dec(Depth);
        end;
        Plain := Plain + Line[i];
      end;
    Plain := TrimRight(Plain);
    Inc(FLine);
  until (Depth <= 0) and (Plain <> '') and not (Plain[Length(Plain)] in ['+', '=']);
end;

function TFormParser.ReadObject: TFormNode;
var
  Line: string;
  p: Integer;
begin
  SkipEmpty;
  if (FLine >= FLines.Count) or not IsObject(Trim(FLines[FLine])) then
    Error('an object should start here');
  Result := TFormNode.Create;
  try
    Line := Trim(FLines[FLine]);
    Result.Kind := FirstWord(Line);
    Line := Trim(Copy(Line, Length(Result.Kind) + 1, MaxInt));
    p := Pos(':', Line);
    Result.Name := Trim(Copy(Line, 1, p - 1));
    Result.ClassText := Trim(Copy(Line, p + 1, MaxInt));
    Inc(FLine);
    while True do
    begin
      SkipEmpty;
      if FLine >= FLines.Count then
        Error(Result.Name + ' has no end');
      Line := Trim(FLines[FLine]);
      if SameText(Line, 'end') then
        Break;
      if IsObject(Line) then
        Result.Add(ReadObject())
      else
      begin
        SetLength(Result.Props, Length(Result.Props) + 1);
        Result.Props[High(Result.Props)] := ReadProperty;
      end;
    end;
    Inc(FLine);
  except
    Result.Free;
    raise;
  end;
end;

function ParseForm(const Source: string): TFormNode;
var
  Parser: TFormParser;
begin
  Parser := TFormParser.Create(Source);
  try
    Result := Parser.ReadObject;
  finally
    Parser.Free;
  end;
end;

function ParseObjects(const Source: string): TFPObjectList;
var
  Parser: TFormParser;
begin
  Result := TFPObjectList.Create(True);
  Parser := TFormParser.Create(Source);
  try
    try
      while not Parser.AtEnd do
        Result.Add(Parser.ReadObject);
    finally
      Parser.Free;
    end;
  except
    Result.Free;
    raise;
  end;
end;

{ Where a new property goes: after the one it follows in After, if Doc has that one. }
procedure InsertProp(Doc, After: TFormNode; Index: Integer);
var
  i, Place: Integer;
begin
  Place := 0;
  for i := Index - 1 downto 0 do
  begin
    Place := Doc.IndexOfProp(After.Props[i].Name) + 1;
    if Place > 0 then
      Break;
  end;
  SetLength(Doc.Props, Length(Doc.Props) + 1);
  for i := High(Doc.Props) downto Place + 1 do
    Doc.Props[i] := Doc.Props[i - 1];
  Doc.Props[Place] := After.Props[Index];
end;

procedure MergeProps(Doc, Before, After: TFormNode);
var
  i, Old, Mine: Integer;
begin
  for i := 0 to High(Before.Props) do
    if After.IndexOfProp(Before.Props[i].Name) < 0 then
      Doc.DeleteProp(Before.Props[i].Name);
  for i := 0 to High(After.Props) do
  begin
    Old := Before.IndexOfProp(After.Props[i].Name);
    if (Old >= 0) and (Before.Props[Old].Text = After.Props[i].Text) then
      Continue;
    Mine := Doc.IndexOfProp(After.Props[i].Name);
    if Mine >= 0 then
      Doc.Props[Mine] := After.Props[i]
    else
      InsertProp(Doc, After, i);
  end;
end;

function SameChildren(A, B: TFormNode): Boolean;
var
  i: Integer;
begin
  Result := A.Count = B.Count;
  for i := 0 to A.Count - 1 do
    if Result then
      Result := SameText(A[i].Name, B[i].Name);
end;

procedure MergeForm(Doc, Before, After: TFormNode);
var
  // all objects of Doc that the designer knows, and those right inside them that it doesn't
  All: TFPObjectList;

  procedure TakeApart(Node: TFormNode);
  var
    i: Integer;
  begin
    All.Add(Node);
    Node.FPlaced := False;
    Node.FWere := TFPObjectList.Create(False);
    for i := 0 to Node.Count - 1 do
      Node.FWere.Add(Node[i]);
    while Node.Count > 0 do
      Node.Extract(Node[Node.Count - 1]);
    for i := 0 to Node.FWere.Count - 1 do
      if Before.Find(TFormNode(Node.FWere[i]).Name) <> nil then
        TakeApart(TFormNode(Node.FWere[i]))
      else
      begin
        All.Add(Node.FWere[i]);
        TFormNode(Node.FWere[i]).FPlaced := False;
      end;
  end;

  function FindMine(const AName: string): TFormNode;
  var
    i: Integer;
  begin
    if AName <> '' then
      for i := 0 to All.Count - 1 do
      begin
        Result := TFormNode(All[i]);
        if (Result.FWere <> nil) and not Result.FPlaced and SameText(Result.Name, AName) then
          Exit;
      end;
    Result := nil;
  end;

  procedure Place(Mine, Node: TFormNode);
  var
    i: Integer;
    Old, Child: TFormNode;
  begin
    Mine.FPlaced := True;
    if Node = After then
      Old := Before
    else
      Old := Before.Find(Node.Name);
    if (Old <> nil) and (Mine.FWere <> nil) then
      MergeProps(Mine, Old, Node);
    if (Old <> nil) and (Mine.FWere <> nil) and SameChildren(Old, Node) then
    begin
      for i := 0 to Mine.FWere.Count - 1 do
      begin
        Child := TFormNode(Mine.FWere[i]);
        Mine.Add(Child);
        Child.FPlaced := True;
      end;
      for i := 0 to Node.Count - 1 do
      begin
        Child := Mine.Find(Node[i].Name);
        if (Child <> nil) and (Child.FWere <> nil) then
          Place(Child, Node[i]);
      end;
      Exit;
    end;
    for i := 0 to Node.Count - 1 do
    begin
      Child := FindMine(Node[i].Name);
      if Child = nil then
      begin
        Child := TFormNode.Create;
        Child.Kind := Node[i].Kind;
        Child.Name := Node[i].Name;
        Child.ClassText := Node[i].ClassText;
        Child.Props := Copy(Node[i].Props);
      end;
      Mine.Add(Child);
      Place(Child, Node[i]);
    end;
    // what the designer doesn't know of stays, at the end
    if Mine.FWere <> nil then
      for i := 0 to Mine.FWere.Count - 1 do
      begin
        Child := TFormNode(Mine.FWere[i]);
        if (Child.FWere = nil) and (Child.Name <> '') then
        begin
          Mine.Add(Child);
          Child.FPlaced := True;
        end;
      end;
  end;

var
  i: Integer;
begin
  All := TFPObjectList.Create(False);
  try
    TakeApart(Doc);
    Place(Doc, After);
    for i := 0 to All.Count - 1 do
    begin
      FreeAndNil(TFormNode(All[i]).FWere);
      if not TFormNode(All[i]).FPlaced then
        All[i].Free;
    end;
  finally
    All.Free;
  end;
end;

function QuoteFormString(const S: string): string;
var
  i: Integer;
  Quoted: Boolean;
begin
  if S = '' then
    Exit('''''');
  Result := '';
  Quoted := False;
  for i := 1 to Length(S) do
    if S[i] < ' ' then
    begin
      if Quoted then
        Result := Result + '''';
      Quoted := False;
      Result := Result + '#' + IntToStr(Ord(S[i]));
    end
    else
    begin
      if not Quoted then
        Result := Result + '''';
      Quoted := True;
      Result := Result + S[i];
      if S[i] = '''' then
        Result := Result + '''';
    end;
  if Quoted then
    Result := Result + '''';
end;

end.
