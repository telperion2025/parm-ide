{ The form that is being designed. It is a real one, made of the Lazarus Component
  Library's own controls in their design state, so that it behaves and looks as it
  will in the program. Lazarus's property editors (its IDEIntf package) say which
  properties there are, show their values and check new ones. }
unit FormModel;

{$mode objfpc}{$H+}

interface

uses
  Classes, SysUtils, TypInfo, Contnrs, process, fpjson, FormText,
  LResources, LCLType, LCLIntf, Graphics, Controls, Forms, Menus, ComCtrls, ExtCtrls, StdCtrls, ActnList,
  LazarusPackageIntf, RegisterLCL, PropEdits, GraphPropEdits, FormEditingIntf, PropEditUtils;

type
  EDesign = class(Exception);

  { Stands in for a control that the designer doesn't know }
  TUnknownControl = class(TCustomControl)
  public
    Title: string;
    procedure Paint; override;
  published
    property Align;
    property Anchors;
  end;

  TUnknownComponent = class(TComponent)
  end;

  { The name of a method in the code that an event calls. An event of the design
    holds one of these as its Data, and no Code, so it never calls anything. }
  TMethodTitle = class
    Name: string;
  end;

  TFormModel = class
  private
    FDoc: TFormNode;      // the form file
    FWritten: TFormNode;  // how the form was written at the last change
    FHost: TForm;
    FRoot: TComponent;
    FHook: TPropertyEditorHook;
    FMethods: TFPHashObjectList;
    FUnknown: TStringList; // name=class of those that the designer doesn't know
    FWarnings: TStringList;
    FEditors: TFPObjectList;
    FAncestor: string;
    FTaken: TStringList;  // names that are spoken for while pasting
    // events of TReader and TWriter
    procedure FindClassToRead(Reader: TReader; const AClassName: string; var ComponentClass: TComponentClass);
    procedure ReadError(Reader: TReader; const Message: string; var Handled: Boolean);
    procedure SkipUnknownProperty(Reader: TReader; Instance: TPersistent; var PropName: string; IsPath: Boolean; var Handled, Skip: Boolean);
    procedure ReadMethod(Reader: TReader; Instance: TPersistent; PropInfo: PPropInfo; const MethodTitle: string; var Handled: Boolean);
    procedure WriteMethod(Writer: TWriter; Instance: TPersistent; PropInfo: PPropInfo; const MethodValue, DefMethodValue: TMethod; var Handled: Boolean);
    function HookMethodName(const Method: TMethod; CheckOwner: TObject; OrigLookupRoot: TPersistent): string;
    procedure AddEditor(Prop: TPropertyEditor);
    procedure AddStand(Node: TFormNode);
    function WriteForm: TFormNode;
    function MethodFor(const AName: string): TMethod;
    function EditorsOf(Items: TPersistentSelectionList): TFPObjectList;
    function FindEditor(const Names: TStringArray; const Path: string; Keep: TFPObjectList): TPropertyEditor;
    function PropertyJson(Editor: TPropertyEditor; const Path: string; Depth: Integer): TJSONObject;
    function UniqueName(const AClassName: string): string;
    function PlaceOf(Control: TControl): TPoint;
    function ParentFor(AClass: TComponentClass; Wanted: TComponent): TComponent;
  public
    constructor Create;
    destructor Destroy; override;
    procedure Load(const Source, AncestorName: string);
    procedure Clear;
    procedure KeepSize(W, H: Integer);
    // Puts the changes of the design in the form file. To call after each change.
    procedure Commit;
    function Text: string;
    function Component(const AName: string): TComponent;
    function Tree: TJSONArray;
    function Properties(Names: TJSONArray): TJSONArray;
    function PropertyValues(Names: TJSONArray; const Path: string): TJSONArray;
    procedure SetProperty(Names: TJSONArray; const Path, Value: string);
    procedure SetPicture(Names: TJSONArray; const Path, FileName: string);
    procedure ChangeCollection(Names: TJSONArray; const Path, Action: string; Index: Integer);
    // The event that a double-click writes code for
    function UsualEvent(const AName: string): string;
    function EventInfo(const AName, Path: string; out Title: string; out Info: PTypeInfo): TComponent;
    procedure SetEvent(Names: TJSONArray; const Path, Method: string);
    procedure SetBounds(Items: TJSONArray);
    function AddNew(const AClassName, Parent: string; X, Y, W, H: Integer): TComponent;
    procedure Delete(Names: TJSONArray);
    procedure Rename(const AName, NewName: string);
    procedure Order(Names: TJSONArray; ToFront: Boolean);
    procedure MoveItem(const AName: string; Step: Integer);
    procedure ShowPage(const AName: string; X, Y: Integer);
    function CopyText(Names: TJSONArray): string;
    procedure Paste(const Objects, Parent: string; Offset: Integer; Added: TStrings);
    property Root: TComponent read FRoot;
    property Host: TForm read FHost;
    property Doc: TFormNode read FDoc;
    property Warnings: TStringList read FWarnings;
  end;

  TPaletteItem = record
    Page: string;
    ComponentClass: TComponentClass;
  end;

var
  Palette: array of TPaletteItem;

procedure RegisterControls;
// The classes that can be added inside one of these, other than by dropping a control on it
function ChildClasses(Component: TComponent): TStringArray;

implementation

type
  TComponentAccess = class(TComponent);
  TControlAccess = class(TControl);
  TWinControlAccess = class(TWinControl);

  TDesignForm = class(TForm);
  TDesignModule = class(TDataModule);

  TRegistrar = class
    class procedure RegisterUnitNow(const TheUnitName: string; RegisterProc: TRegisterProc);
  end;

procedure RegisterPage(const Page: string; Classes: array of TComponentClass);
var
  i: Integer;
begin
  for i := 0 to High(Classes) do
  begin
    RegisterClass(Classes[i]);
    SetLength(Palette, Length(Palette) + 1);
    Palette[High(Palette)].Page := Page;
    Palette[High(Palette)].ComponentClass := Classes[i];
  end;
end;

procedure RegisterHidden(Classes: array of TComponentClass);
var
  i: Integer;
begin
  for i := 0 to High(Classes) do
    RegisterClass(Classes[i]);
end;

class procedure TRegistrar.RegisterUnitNow(const TheUnitName: string; RegisterProc: TRegisterProc);
begin
  if RegisterProc <> nil then
    RegisterProc();
end;

procedure RegisterControls;
begin
  RegisterComponentsProc := @RegisterPage;
  RegisterNoIconProc := @RegisterHidden;
  RegisterUnitProc := @TRegistrar.RegisterUnitNow;
  RegisterLCL.Register;
  RegisterClasses([TMenuItem, TTabSheet, TPage, TToolButton, TAction]);
end;

function ChildClasses(Component: TComponent): TStringArray;
begin
  Result := nil;
  if (Component is TMenu) or (Component is TMenuItem) then
    Result := TStringArray.Create('TMenuItem')
  else if Component is TPageControl then
    Result := TStringArray.Create('TTabSheet')
  else if Component is TNotebook then
    Result := TStringArray.Create('TPage')
  else if Component is TToolBar then
    Result := TStringArray.Create('TToolButton')
  else if Component is TActionList then
    Result := TStringArray.Create('TAction');
end;

{ TUnknownControl }

procedure TUnknownControl.Paint;
begin
  Canvas.Brush.Color := clBtnFace;
  Canvas.Pen.Color := clGray;
  Canvas.Pen.Style := psDash;
  Canvas.Rectangle(0, 0, Width, Height);
  Canvas.TextOut(4, 4, Title);
end;

{ TFormModel: loading and writing }

constructor TFormModel.Create;
begin
  FMethods := TFPHashObjectList.Create(True);
  FUnknown := TStringList.Create;
  FWarnings := TStringList.Create;
  FTaken := TStringList.Create;
  FHook := TPropertyEditorHook.Create(nil);
  FHook.AddHandlerGetMethodName(@HookMethodName);
  GlobalDesignHook := FHook;
end;

destructor TFormModel.Destroy;
begin
  Clear;
  FHook.Free;
  FMethods.Free;
  FUnknown.Free;
  FWarnings.Free;
  FTaken.Free;
  inherited Destroy;
end;

procedure TFormModel.Clear;
begin
  FHook.LookupRoot := nil;
  FreeAndNil(FRoot);
  FreeAndNil(FHost);
  FreeAndNil(FDoc);
  FreeAndNil(FWritten);
  FUnknown.Clear;
  FWarnings.Clear;
end;

{ A process that is active would run its program when the form is opened }
procedure KeepStill(Node: TFormNode);
begin
  Node.DeleteProp('Active');
end;

{ Lazarus's classes that are in no package the designer has are only boxes }
procedure TFormModel.AddStand(Node: TFormNode);
const
  Kept: array[0..5] of string = ('Left', 'Top', 'Width', 'Height', 'Align', 'Anchors');
var
  i, j: Integer;
  Child, Stand: TFormNode;
  Found: TPersistentClass;
begin
  for i := 0 to Node.Count - 1 do
  begin
    Child := Node[i];
    Found := GetClass(Child.ClassTitle);
    if (Child.Kind = 'object') and (Found <> nil) and Found.InheritsFrom(TComponent) then
    begin
      if Found.InheritsFrom(TProcess) then
        KeepStill(Child);
      AddStand(Child);
      Continue;
    end;
    FUnknown.Values[Child.Name] := Child.ClassTitle;
    Stand := TFormNode.Create;
    try
      for j := 0 to High(Kept) do
        if Child.Prop(Kept[j]) <> '' then
          Stand.SetProp(Kept[j], Child.Prop(Kept[j]));
      Child.Props := Copy(Stand.Props);
    finally
      Stand.Free;
    end;
    Child.Kind := 'object';
    if Child.Prop('Width') <> '' then
      Child.ClassText := 'TUnknownControl'
    else
      Child.ClassText := 'TUnknownComponent';
    while Child.Count > 0 do
      Child.Extract(Child[0]).Free;
  end;
end;

procedure TFormModel.Load(const Source, AncestorName: string);
var
  Known: TFormNode;
  Input, Binary: TStringStream;
  Reader: TReader;
  DestroyDriver: Boolean;
  Kind: string;
  i: Integer;
begin
  Clear;
  FDoc := ParseForm(Source);
  if FDoc.Kind <> 'object' then
    raise EDesign.Create('This form is based on another form of the project. The designer can''t show those yet.');
  FAncestor := AncestorName;
  Kind := LowerCase(AncestorName);
  if (Kind = '') or (Kind = 'tform') or (Kind = 'tcustomform') then
    FRoot := TDesignForm.CreateNew(nil)
  else if (Kind = 'tframe') or (Kind = 'tcustomframe') then
    FRoot := TFrame.Create(nil)
  else if Kind = 'tdatamodule' then
    FRoot := TDesignModule.CreateNew(nil)
  else
    raise EDesign.CreateFmt('%s is a kind of %s, which the designer doesn''t know. It can show kinds of TForm, TFrame and TDataModule.', [FDoc.ClassTitle, AncestorName]);

  TComponentAccess(FRoot).SetDesigning(True);
  Known := FDoc.Clone;
  Input := nil;
  Binary := TStringStream.Create('');
  Reader := nil;
  DestroyDriver := False;
  try
    AddStand(Known);
    Input := TStringStream.Create(Known.AsText);
    LRSObjectTextToBinary(Input, Binary);
    Binary.Position := 0;
    Reader := CreateLRSReader(Binary, DestroyDriver);
    Reader.OnFindComponentClass := @FindClassToRead;
    Reader.OnError := @ReadError;
    Reader.OnPropertyNotFound := @SkipUnknownProperty;
    Reader.OnSetMethodProperty := @ReadMethod;
    Reader.ReadRootComponent(FRoot);
  finally
    if DestroyDriver and (Reader <> nil) then
      Reader.Driver.Free;
    Reader.Free;
    Binary.Free;
    Input.Free;
    Known.Free;
  end;
  FRoot.Name := FDoc.Name;
  // a control without a caption takes its name for one
  if (FRoot is TControl) and (FDoc.Prop('Caption') = '') then
    TControl(FRoot).Caption := '';
  for i := 0 to FRoot.ComponentCount - 1 do
    if FRoot.Components[i] is TUnknownControl then
      TUnknownControl(FRoot.Components[i]).Title := FUnknown.Values[FRoot.Components[i].Name];

  if FRoot is TWinControl then
  begin
    FHost := TForm.CreateNew(nil);
    FHost.BorderStyle := bsNone;
    FHost.ShowInTaskBar := stNever;
    FHost.SetBounds(0, 0, TWinControl(FRoot).Width, TWinControl(FRoot).Height);
    TWinControl(FRoot).ControlStyle := TWinControl(FRoot).ControlStyle - [csNoDesignVisible];
    TWinControl(FRoot).SetBounds(0, 0, TWinControl(FRoot).Width, TWinControl(FRoot).Height);
    TWinControl(FRoot).Parent := FHost;
  end;
  KeepSize(StrToIntDef(FDoc.Prop('ClientWidth'), 0), StrToIntDef(FDoc.Prop('ClientHeight'), 0));
  FHook.LookupRoot := FRoot;
  FWritten := WriteForm;
end;

{ On Linux a menu takes its room from the window in here, which it doesn't in a program }
procedure TFormModel.KeepSize(W, H: Integer);
var
  Form: TWinControl;
begin
  if not (FRoot is TWinControl) then
    Exit;
  Form := TWinControl(FRoot);
  if W > 0 then
    Form.ClientWidth := W;
  if H > 0 then
    Form.ClientHeight := H;
  FHost.SetBounds(0, 0, Form.Width, Form.Height);
end;

procedure TFormModel.FindClassToRead(Reader: TReader; const AClassName: string; var ComponentClass: TComponentClass);
begin
  if AClassName = 'TUnknownControl' then
    ComponentClass := TUnknownControl
  else if AClassName = 'TUnknownComponent' then
    ComponentClass := TUnknownComponent;
end;

procedure TFormModel.ReadError(Reader: TReader; const Message: string; var Handled: Boolean);
begin
  FWarnings.Add(Message);
  Handled := True;
end;

procedure TFormModel.SkipUnknownProperty(Reader: TReader; Instance: TPersistent; var PropName: string; IsPath: Boolean; var Handled, Skip: Boolean);
begin
  // it stays in the file, see MergeForm
  Handled := True;
  Skip := True;
end;

function TFormModel.MethodFor(const AName: string): TMethod;
var
  Title: TMethodTitle;
begin
  Result.Code := nil;
  Result.Data := nil;
  if AName = '' then
    Exit;
  Title := TMethodTitle(FMethods.Find(LowerCase(AName)));
  if Title = nil then
  begin
    Title := TMethodTitle.Create;
    Title.Name := AName;
    FMethods.Add(LowerCase(AName), Title);
  end;
  Result.Data := Title;
end;

procedure TFormModel.ReadMethod(Reader: TReader; Instance: TPersistent; PropInfo: PPropInfo; const MethodTitle: string; var Handled: Boolean);
begin
  SetMethodProp(Instance, PropInfo, MethodFor(MethodTitle));
  Handled := True;
end;

function TitleOf(const Method: TMethod): string;
begin
  Result := '';
  if (Method.Code = nil) and (Method.Data <> nil) and (TObject(Method.Data) is TMethodTitle) then
    Result := TMethodTitle(Method.Data).Name;
end;

procedure TFormModel.WriteMethod(Writer: TWriter; Instance: TPersistent; PropInfo: PPropInfo; const MethodValue, DefMethodValue: TMethod; var Handled: Boolean);
begin
  Handled := True;
  if TitleOf(MethodValue) = '' then
    Exit;
  Writer.Driver.BeginProperty(Writer.PropertyPath + PropInfo^.Name);
  Writer.Driver.WriteMethodName(TitleOf(MethodValue));
  Writer.Driver.EndProperty;
end;

function TFormModel.HookMethodName(const Method: TMethod; CheckOwner: TObject; OrigLookupRoot: TPersistent): string;
begin
  Result := TitleOf(Method);
end;

function TFormModel.WriteForm: TFormNode;
var
  Binary, Output: TStringStream;
  Writer: TWriter;
  DestroyDriver: Boolean;
begin
  Binary := TStringStream.Create('');
  Output := TStringStream.Create('');
  Writer := nil;
  DestroyDriver := False;
  try
    Writer := CreateLRSWriter(Binary, DestroyDriver);
    Writer.OnWriteMethodProperty := @WriteMethod;
    Writer.WriteDescendent(FRoot, nil);
    if DestroyDriver then
      Writer.Driver.Free;
    FreeAndNil(Writer);
    Binary.Position := 0;
    LRSObjectBinaryToText(Binary, Output);
    Result := ParseForm(Output.DataString);
  finally
    Writer.Free;
    Output.Free;
    Binary.Free;
  end;
end;

procedure TFormModel.Commit;
var
  Now: TFormNode;
begin
  Now := WriteForm;
  MergeForm(FDoc, FWritten, Now);
  FWritten.Free;
  FWritten := Now;
end;

function TFormModel.Text: string;
begin
  Result := FDoc.AsText;
end;

{ What there is }

function TFormModel.Component(const AName: string): TComponent;
begin
  if (FRoot <> nil) and SameText(AName, FRoot.Name) then
    Exit(FRoot);
  Result := nil;
  if FRoot <> nil then
    Result := FRoot.FindComponent(AName);
  if Result = nil then
    raise EDesign.CreateFmt('There is no %s on this form', [AName]);
end;

{ Where a control is in the picture, which starts at the form's client area }
function TFormModel.PlaceOf(Control: TControl): TPoint;
var
  Origin: TPoint;
begin
  Result := Point(0, 0);
  if (Control = FRoot) or (Control.Parent = nil) then
    Exit;
  Origin := TWinControl(FRoot).ClientToScreen(Point(0, 0));
  Result := Control.Parent.ClientToScreen(Point(Control.Left, Control.Top));
  Result.X := Result.X - Origin.X;
  Result.Y := Result.Y - Origin.Y;
end;

function ShownIn(Control: TControl; Root: TComponent): Boolean;
begin
  while (Control <> nil) and (Control <> Root) do
  begin
    if (csNoDesignVisible in Control.ControlStyle) and not Control.Visible then
      Exit(False);
    if (Control is TCustomPage) and (Control.Parent is TCustomTabControl) and
      (TCustomTabControl(Control.Parent).PageIndex <> TCustomPage(Control).PageIndex) then
      Exit(False);
    Control := Control.Parent;
  end;
  Result := Control <> nil;
end;

type
  { Collects the components inside another one in the order of the form file }
  TChildren = class
    List: TFPList;
    procedure Take(Child: TComponent);
  end;

procedure TChildren.Take(Child: TComponent);
begin
  List.Add(Child);
end;

function TFormModel.Tree: TJSONArray;

  procedure Visit(Item: TComponent; const Parent: string);
  var
    Json: TJSONObject;
    Place, Inner: TPoint;
    Kinds: TStringArray;
    Children: TChildren;
    i: Integer;
    Kind: string;
  begin
    Json := TJSONObject.Create(['name', Item.Name, 'parent', Parent]);
    Result.Add(Json);
    Kind := Item.ClassName;
    if Item = FRoot then
      Kind := FDoc.ClassTitle
    else if FUnknown.Values[Item.Name] <> '' then
    begin
      Kind := FUnknown.Values[Item.Name];
      Json.Add('unknown', True);
    end;
    Json.Add('class', Kind);
    if Item is TControl then
    begin
      Place := PlaceOf(TControl(Item));
      Json.Add('x', Place.X);
      Json.Add('y', Place.Y);
      if Item = FRoot then
      begin
        Json.Add('w', TControl(Item).ClientWidth);
        Json.Add('h', TControl(Item).ClientHeight);
      end
      else
      begin
        Json.Add('w', TControl(Item).Width);
        Json.Add('h', TControl(Item).Height);
      end;
      if (Item is TWinControl) and (Item <> FRoot) then
      begin
        // where the coordinates of the controls inside it start
        Inner := TWinControl(Item).ClientToScreen(Point(0, 0)).Subtract(TWinControl(FRoot).ClientToScreen(Point(0, 0)));
        Json.Add('cx', Inner.X);
        Json.Add('cy', Inner.Y);
      end;
      Json.Add('shown', ShownIn(TControl(Item), FRoot));
      Json.Add('container', (Item is TWinControl) and (csAcceptsControls in TControl(Item).ControlStyle) and not (Item is TUnknownControl));
      Json.Add('fixed', (csDesignFixedBounds in TControl(Item).ControlStyle) or (TControl(Item).Align = alClient));
      Json.Add('tabs', Item is TCustomTabControl);
    end
    else if Item <> FRoot then
    begin
      Json.Add('hidden', True);
      // parts of a menu or a list of actions are only in the list of components
      if (not Item.HasParent) or (Item.GetParentComponent = nil) then
      begin
        Json.Add('x', LeftFromDesignInfo(Item.DesignInfo));
        Json.Add('y', TopFromDesignInfo(Item.DesignInfo));
      end;
    end
    else
      Json.Add('container', True);
    if Item is TMenuItem then
      Json.Add('caption', TMenuItem(Item).Caption)
    else if Item is TCustomForm then
      Json.Add('caption', TCustomForm(Item).Caption);
    Kinds := ChildClasses(Item);
    if Kinds <> nil then
      Json.Add('add', Kinds[0]);
    if Item is TUnknownControl then
      Exit;
    Children := TChildren.Create;
    Children.List := TFPList.Create;
    try
      TComponentAccess(Item).GetChildren(@Children.Take, FRoot);
      for i := 0 to Children.List.Count - 1 do
        if TComponent(Children.List[i]).Owner = FRoot then
          Visit(TComponent(Children.List[i]), Item.Name);
    finally
      Children.List.Free;
      Children.Free;
    end;
  end;

begin
  Result := TJSONArray.Create;
  Visit(FRoot, '');
end;

{ Properties }

procedure TFormModel.AddEditor(Prop: TPropertyEditor);
begin
  // see KeepStill
  if (Prop.GetComponent(0) is TProcess) and SameText(Prop.GetName, 'Active') then
    Prop.Free
  else
    FEditors.Add(Prop);
end;

function TFormModel.EditorsOf(Items: TPersistentSelectionList): TFPObjectList;
begin
  Result := TFPObjectList.Create(True);
  FEditors := Result;
  GetPersistentProperties(Items, tkProperties + [tkMethod, tkInterface], FHook, @AddEditor, nil);
end;

function SelectionOf(Model: TFormModel; const Names: TStringArray): TPersistentSelectionList;
var
  i: Integer;
begin
  Result := TPersistentSelectionList.Create;
  for i := 0 to High(Names) do
    Result.Add(Model.Component(Names[i]));
end;

function NamesOf(Names: TJSONArray): TStringArray;
var
  i: Integer;
begin
  Result := nil;
  SetLength(Result, Names.Count);
  for i := 0 to Names.Count - 1 do
    Result[i] := Names.Strings[i];
end;

type
  TEditorAccess = class(TPropertyEditor);

{ Finds the editor of a property such as Font.Name or Panels[1].Text. The editors
  made on the way go in Keep, because an inner one can need the outer one. }
function TFormModel.FindEditor(const Names: TStringArray; const Path: string; Keep: TFPObjectList): TPropertyEditor;
var
  Items: TPersistentSelectionList;
  Editors: TFPObjectList;
  Parts: TStringArray;
  Part: string;
  i, j, p, Index: Integer;
  Collection: TCollection;
begin
  Items := SelectionOf(Self, Names);
  try
    Editors := EditorsOf(Items);
  finally
    Items.Free;
  end;
  Keep.Add(Editors);
  Parts := Path.Split(['.']);
  Result := nil;
  for i := 0 to High(Parts) do
  begin
    Part := Parts[i];
    Index := -1;
    p := Pos('[', Part);
    if p > 0 then
    begin
      Index := StrToInt(Copy(Part, p + 1, Length(Part) - p - 1));
      Part := Copy(Part, 1, p - 1);
    end;
    Result := nil;
    for j := 0 to Editors.Count - 1 do
      if SameText(TPropertyEditor(Editors[j]).GetName, Part) then
        Result := TPropertyEditor(Editors[j]);
    if Result = nil then
      raise EDesign.CreateFmt('There is no property %s', [Path]);
    if Index >= 0 then
    begin
      Collection := Result.GetObjectValue as TCollection;
      Items := TPersistentSelectionList.Create;
      try
        Items.Add(Collection.Items[Index]);
        Editors := EditorsOf(Items);
      finally
        Items.Free;
      end;
      Keep.Add(Editors);
    end
    else if i < High(Parts) then
    begin
      Editors := TFPObjectList.Create(True);
      Keep.Add(Editors);
      FEditors := Editors;
      Result.GetProperties(@AddEditor);
    end;
  end;
end;

function CssColor(Color: TColor): string;
var
  Value: LongInt;
begin
  Value := ColorToRGB(Color);
  Result := Format('#%.2x%.2x%.2x', [Red(Value), Green(Value), Blue(Value)]);
end;

function TFormModel.PropertyJson(Editor: TPropertyEditor; const Path: string; Depth: Integer): TJSONObject;
var
  Attributes: TPropertyAttributes;
  Info: PTypeInfo;
  Value: TObject;
  Kind: string;
  Inner: TFPObjectList;
  Children, Item: TJSONArray;
  Items: TPersistentSelectionList;
  i, j: Integer;
begin
  Result := TJSONObject.Create(['name', string(Editor.GetName), 'path', Path]);
  Attributes := Editor.GetAttributes;
  Info := Editor.GetPropType;
  Kind := 'text';
  Value := nil;
  if Info^.Kind = tkClass then
    Value := Editor.GetObjectValue;
  if Info^.Kind = tkMethod then
    Kind := 'event'
  else if (Info^.Kind = tkBool) or (Info = TypeInfo(Boolean)) or (Editor is TSetElementPropertyEditor) then
    Kind := 'boolean'
  else if Info = TypeInfo(TColor) then
    Kind := 'color'
  else if (Info = TypeInfo(TCaption)) or (Info = TypeInfo(TTranslateString)) then
    Kind := 'caption'
  else if Value is TStrings then
    Kind := 'strings'
  else if (Value is TPicture) or ((Info^.Kind = tkClass) and GetTypeData(Info)^.ClassType.InheritsFrom(TGraphic)) then
    Kind := 'picture'
  else if Value is TCollection then
    Kind := 'collection'
  else if paValueList in Attributes then
  begin
    if Info^.Kind in [tkEnumeration, tkClass] then
      Kind := 'choice'
    else
      Kind := 'list';
  end;
  Result.Add('kind', Kind);
  if Kind = 'strings' then
    Result.Add('value', TStrings(Value).Text)
  else if Editor.AllEqual then
  begin
    if Kind = 'event' then
      Result.Add('value', TitleOf(Editor.GetMethodValue))
    else if (Kind = 'choice') or (Kind = 'boolean') then
      Result.Add('value', Editor.GetValue)
    else
      Result.Add('value', Editor.GetVisualValue);
  end
  else
    Result.Add('mixed', True);
  if (Kind = 'color') and Editor.AllEqual then
    Result.Add('css', CssColor(TColor(Editor.GetOrdValue)));
  if (paReadOnly in Attributes) or (Editor.IsReadOnly) then
    Result.Add('readOnly', True);

  if Depth > 3 then
    Exit;
  if (Value is TCollection) and (Editor.PropCount = 1) then
  begin
    Children := TJSONArray.Create;
    Result.Add('items', Children);
    for i := 0 to TCollection(Value).Count - 1 do
    begin
      Item := TJSONArray.Create;
      Children.Add(Item);
      Items := TPersistentSelectionList.Create;
      Items.Add(TCollection(Value).Items[i]);
      Inner := EditorsOf(Items);
      Items.Free;
      try
        for j := 0 to Inner.Count - 1 do
          Item.Add(PropertyJson(TPropertyEditor(Inner[j]), Format('%s[%d].%s', [Path, i, TPropertyEditor(Inner[j]).GetName]), Depth + 1));
      finally
        Inner.Free;
      end;
    end;
  end
  // The properties of another component are shown when that one is selected
  else if (paSubProperties in Attributes) and not (Value is TComponent) and (Kind <> 'strings') and (Kind <> 'picture') then
  begin
    Inner := TFPObjectList.Create(True);
    try
      FEditors := Inner;
      Editor.GetProperties(@AddEditor);
      if Inner.Count > 0 then
      begin
        Children := TJSONArray.Create;
        Result.Add('children', Children);
        for i := 0 to Inner.Count - 1 do
          Children.Add(PropertyJson(TPropertyEditor(Inner[i]), Path + '.' + TPropertyEditor(Inner[i]).GetName, Depth + 1));
      end;
    finally
      Inner.Free;
    end;
  end;
end;

function TFormModel.Properties(Names: TJSONArray): TJSONArray;
var
  Items: TPersistentSelectionList;
  Editors: TFPObjectList;
  i: Integer;
  Json: TJSONObject;
  Side: string;
begin
  Result := TJSONArray.Create;
  if (Names.Count = 1) and (FUnknown.Values[Names.Strings[0]] <> '') then
    Exit;
  Items := SelectionOf(Self, NamesOf(Names));
  Editors := nil;
  try
    Editors := EditorsOf(Items);
    for i := 0 to Editors.Count - 1 do
    begin
      if (Names.Count > 1) and not (paMultiSelect in TPropertyEditor(Editors[i]).GetAttributes) then
        Continue;
      Json := PropertyJson(TPropertyEditor(Editors[i]), TPropertyEditor(Editors[i]).GetName, 0);
      // The form stands at 0, 0 in here. Its real place is in the file.
      Side := LowerCase(Json.Strings['name']);
      if (Names.Count = 1) and SameText(Names.Strings[0], FRoot.Name) and (FRoot is TWinControl) and ((Side = 'left') or (Side = 'top')) then
      begin
        Json.Delete('value');
        if FDoc.Prop(Side) = '' then
          Json.Add('value', '0')
        else
          Json.Add('value', FDoc.Prop(Side));
      end;
      Result.Add(Json);
    end;
  finally
    Editors.Free;
    Items.Free;
  end;
end;

type
  TValues = class
    List: TStringList;
    procedure Take(const S: string);
  end;

procedure TValues.Take(const S: string);
begin
  List.Add(S);
end;

function TFormModel.PropertyValues(Names: TJSONArray; const Path: string): TJSONArray;
var
  Keep: TFPObjectList;
  Values: TValues;
  i: Integer;
  Editor: TPropertyEditor;
begin
  Result := TJSONArray.Create;
  Keep := TFPObjectList.Create(True);
  Values := TValues.Create;
  Values.List := TStringList.Create;
  try
    Editor := FindEditor(NamesOf(Names), Path, Keep);
    Editor.GetValues(@Values.Take);
    Values.List.Sorted := paSortList in Editor.GetAttributes;
    for i := 0 to Values.List.Count - 1 do
      Result.Add(Values.List[i]);
  finally
    Values.List.Free;
    Values.Free;
    Keep.Free;
  end;
end;

procedure TFormModel.SetProperty(Names: TJSONArray; const Path, Value: string);
var
  Keep: TFPObjectList;
  Editor: TPropertyEditor;
  i: Integer;
  Lines: TStringList;
begin
  if (Names.Count = 1) and SameText(Path, 'Name') then
  begin
    Rename(Names.Strings[0], Value);
    Exit;
  end;
  if (Names.Count = 1) and SameText(Names.Strings[0], FRoot.Name) and (FRoot is TWinControl) and (SameText(Path, 'Left') or SameText(Path, 'Top')) then
  begin
    FDoc.SetProp(Path, IntToStr(StrToInt(Trim(Value))));
    Exit;
  end;
  Keep := TFPObjectList.Create(True);
  try
    Editor := FindEditor(NamesOf(Names), Path, Keep);
    if (Editor.GetPropType^.Kind = tkClass) and (Editor.GetObjectValue is TStrings) then
    begin
      Lines := TStringList.Create;
      try
        Lines.Text := Value;
        for i := 0 to Editor.PropCount - 1 do
          TStrings(Editor.GetObjectValueAt(i)).Assign(Lines);
      finally
        Lines.Free;
      end;
    end
    else
      Editor.SetValue(Value);
  finally
    Keep.Free;
  end;
end;

procedure TFormModel.SetPicture(Names: TJSONArray; const Path, FileName: string);
var
  Keep: TFPObjectList;
  Editor: TPropertyEditor;
  i: Integer;
  Picture: TPicture;
  Target: TObject;
begin
  Keep := TFPObjectList.Create(True);
  Picture := TPicture.Create;
  try
    Editor := FindEditor(NamesOf(Names), Path, Keep);
    if FileName <> '' then
      Picture.LoadFromFile(FileName);
    for i := 0 to Editor.PropCount - 1 do
    begin
      Target := Editor.GetObjectValueAt(i);
      if Target is TPicture then
        TPicture(Target).Assign(Picture)
      else if Target is TGraphic then
      begin
        if FileName = '' then
          TGraphic(Target).Clear
        else
          TGraphic(Target).Assign(Picture.Graphic);
      end;
    end;
  finally
    Picture.Free;
    Keep.Free;
  end;
end;

procedure TFormModel.ChangeCollection(Names: TJSONArray; const Path, Action: string; Index: Integer);
var
  Keep: TFPObjectList;
  Collection: TCollection;
begin
  Keep := TFPObjectList.Create(True);
  try
    Collection := FindEditor(NamesOf(Names), Path, Keep).GetObjectValue as TCollection;
    case Action of
      'add':
        begin
          // Only this style shows columns, and in others Qt says that they are 0 wide
          if Collection is TListColumns then
            TListView(Component(Names.Strings[0])).ViewStyle := vsReport;
          Collection.Add;
        end;
      'delete': Collection.Delete(Index);
      'up': if Index > 0 then Collection.Items[Index].Index := Index - 1;
      'down': if Index < Collection.Count - 1 then Collection.Items[Index].Index := Index + 1;
    end;
  finally
    Keep.Free;
  end;
end;

{ Events }

function TFormModel.UsualEvent(const AName: string): string;
const
  Usual: array[0..7] of string = ('OnClick', 'OnCreate', 'OnChange', 'OnTimer', 'OnExecute', 'OnEditingDone', 'OnPaint', 'OnSelectionChange');
var
  Item: TComponent;
begin
  Item := Component(AName);
  if (Item = FRoot) and not (Item is TFrame) then
    Exit('OnCreate');
  for Result in Usual do
    if GetPropInfo(Item, Result, [tkMethod]) <> nil then
      Exit;
  raise EDesign.CreateFmt('%s has no event to write code for', [AName]);
end;

// Gives the component, its method for the event or a title for a new one, and the type of the event
function TFormModel.EventInfo(const AName, Path: string; out Title: string; out Info: PTypeInfo): TComponent;
var
  Prop: PPropInfo;
begin
  Result := Component(AName);
  Prop := GetPropInfo(Result, Path, [tkMethod]);
  if Prop = nil then
    raise EDesign.CreateFmt('%s has no event %s', [AName, Path]);
  Title := TitleOf(GetMethodProp(Result, Prop));
  if Title = '' then
    Title := TMethodPropertyEditor.GetDefaultMethodName(FRoot, Result, FDoc.ClassTitle, Result.Name, Prop^.Name);
  Info := Prop^.PropType;
end;

procedure TFormModel.SetEvent(Names: TJSONArray; const Path, Method: string);
var
  i: Integer;
  Name: string;
begin
  if (Method <> '') and not IsValidIdent(Method) then
    raise EDesign.CreateFmt('"%s" can''t be the name of a method', [Method]);
  for i := 0 to Names.Count - 1 do
  begin
    Name := Path;
    SetMethodProp(Component(Names.Strings[i]), Name, MethodFor(Method));
  end;
end;

{ Changes }

procedure TFormModel.SetBounds(Items: TJSONArray);
var
  i: Integer;
  Json: TJSONObject;
  Item: TComponent;
  Target: TComponent;
  Control: TControl;
begin
  for i := 0 to Items.Count - 1 do
  begin
    Json := Items.Objects[i];
    Item := Component(Json.Strings['name']);
    if not (Item is TControl) then
    begin
      Item.DesignInfo := LeftTopToDesignInfo(Json.Get('x', 0), Json.Get('y', 0));
      Continue;
    end;
    Control := TControl(Item);
    if Item = FRoot then
    begin
      Control.ClientWidth := Json.Get('w', Control.ClientWidth);
      Control.ClientHeight := Json.Get('h', Control.ClientHeight);
      FHost.SetBounds(0, 0, Control.Width, Control.Height);
      Continue;
    end;
    if Json.Get('parent', '') <> '' then
    begin
      Target := Component(Json.Strings['parent']);
      if (Target <> Control.Parent) and (Target is TWinControl) then
      begin
        if (Control is TWinControl) and ((Target = Control) or TWinControl(Control).IsParentOf(TWinControl(Target))) then
          raise EDesign.Create('A control can''t go inside itself');
        Control.Parent := TWinControl(Target);
      end;
    end;
    Control.SetBounds(Json.Get('x', Control.Left), Json.Get('y', Control.Top), Json.Get('w', Control.Width), Json.Get('h', Control.Height));
  end;
end;

function TFormModel.UniqueName(const AClassName: string): string;
var
  Base: string;
  i: Integer;
begin
  Base := AClassName;
  if (Length(Base) > 1) and (Base[1] in ['T', 't']) then
    System.Delete(Base, 1, 1);
  i := 1;
  while (FRoot.FindComponent(Base + IntToStr(i)) <> nil) or (FDoc.Find(Base + IntToStr(i)) <> nil) or (FTaken.IndexOf(Base + IntToStr(i)) >= 0) or SameText(FRoot.Name, Base + IntToStr(i)) do
    Inc(i);
  Result := Base + IntToStr(i);
end;

{ The nearest one around the wanted place that can hold it }
function TFormModel.ParentFor(AClass: TComponentClass; Wanted: TComponent): TComponent;
var
  Kinds: TStringArray;
  i: Integer;
begin
  Result := Wanted;
  Kinds := ChildClasses(Result);
  for i := 0 to High(Kinds) do
    if AClass.ClassNameIs(Kinds[i]) then
      Exit;
  if not AClass.InheritsFrom(TControl) then
    Exit(FRoot);
  while (Result <> nil) and (Result <> FRoot) and not ((Result is TWinControl) and not (Result is TUnknownControl) and (csAcceptsControls in TWinControl(Result).ControlStyle)) do
    if Result is TControl then
      Result := TControl(Result).Parent
    else
      Result := nil;
  if Result = nil then
    Result := FRoot;
end;

function TFormModel.AddNew(const AClassName, Parent: string; X, Y, W, H: Integer): TComponent;
var
  Kind: TPersistentClass;
  Target: TComponent;
  Control: TControl;
begin
  Kind := GetClass(AClassName);
  if (Kind = nil) or not Kind.InheritsFrom(TComponent) then
    raise EDesign.CreateFmt('The designer doesn''t know %s', [AClassName]);
  Target := ParentFor(TComponentClass(Kind), Component(Parent));
  if Kind.InheritsFrom(TControl) and not (Target is TWinControl) then
    raise EDesign.CreateFmt('%s can''t hold controls', [Target.Name]);
  Result := TComponentClass(Kind).Create(FRoot);
  try
    Result.Name := UniqueName(AClassName);
    if Result is TMenuItem then
    begin
      TMenuItem(Result).Caption := Result.Name;
      if Target is TMenu then
        TMenu(Target).Items.Add(TMenuItem(Result))
      else if Target is TMenuItem then
        TMenuItem(Target).Add(TMenuItem(Result));
    end
    else if Result is TContainedAction then
    begin
      if Target is TCustomActionList then
        TContainedAction(Result).ActionList := TCustomActionList(Target);
    end
    else if Result is TControl then
    begin
      Control := TControl(Result);
      if W <= 0 then
        W := Control.Width;
      if H <= 0 then
        H := Control.Height;
      Control.SetBounds(X, Y, W, H);
      Control.Parent := TWinControl(Target);
      if Result is TPageControl then
        AddNew('TTabSheet', Result.Name, 0, 0, 0, 0)
      else if Result is TCustomPage then
        TCustomTabControl(Target).PageIndex := TCustomPage(Result).PageIndex;
    end
    else
      Result.DesignInfo := LeftTopToDesignInfo(X, Y);
  except
    Result.Free;
    raise;
  end;
end;

procedure TFormModel.Delete(Names: TJSONArray);
var
  i: Integer;
  Item: TComponent;

  // the ones inside it belong to the form, and would stay otherwise
  procedure Remove(One: TComponent);
  var
    Children: TChildren;
    j: Integer;
  begin
    Children := TChildren.Create;
    Children.List := TFPList.Create;
    try
      TComponentAccess(One).GetChildren(@Children.Take, FRoot);
      for j := Children.List.Count - 1 downto 0 do
        if TComponent(Children.List[j]).Owner = FRoot then
          Remove(TComponent(Children.List[j]));
    finally
      Children.List.Free;
      Children.Free;
    end;
    One.Free;
  end;

begin
  for i := 0 to Names.Count - 1 do
  begin
    Item := FRoot.FindComponent(Names.Strings[i]);
    if Item <> nil then
      Remove(Item);
  end;
end;

procedure TFormModel.Rename(const AName, NewName: string);
var
  Item: TComponent;
  Old: string;
  i: Integer;
begin
  Item := Component(AName);
  Old := Item.Name;
  if NewName = Old then
    Exit;
  if not IsValidIdent(NewName) then
    raise EDesign.CreateFmt('"%s" can''t be a name. Use letters, digits and _, and start with a letter.', [NewName]);
  if not SameText(Old, NewName) and ((FDoc.Find(NewName) <> nil) or (FRoot.FindComponent(NewName) <> nil)) then
    raise EDesign.CreateFmt('There already is a %s on this form', [NewName]);
  // the class of a form goes with its name
  if (Item = FRoot) and SameText(FDoc.ClassTitle, 'T' + Old) then
    FDoc.ClassText := 'T' + NewName;
  FDoc.Find(Old).Name := NewName;
  FWritten.Find(Old).Name := NewName;
  i := FUnknown.IndexOfName(Old);
  if i >= 0 then
    FUnknown[i] := NewName + '=' + FUnknown.ValueFromIndex[i];
  Item.Name := NewName;
end;

procedure TFormModel.Order(Names: TJSONArray; ToFront: Boolean);
var
  i: Integer;
  Item: TComponent;
begin
  for i := 0 to Names.Count - 1 do
  begin
    Item := Component(Names.Strings[i]);
    if (Item is TControl) and (Item <> FRoot) then
      if ToFront then
        TControl(Item).BringToFront
      else
        TControl(Item).SendToBack;
  end;
end;

{ Moves a page or a menu item among its neighbours }
procedure TFormModel.MoveItem(const AName: string; Step: Integer);
var
  Item: TComponent;
  Around: TMenuItem;
  Place: Integer;
begin
  Item := Component(AName);
  if Item is TMenuItem then
  begin
    Around := TMenuItem(Item).Parent;
    Place := TMenuItem(Item).MenuIndex + Step;
    if (Around <> nil) and (Place >= 0) and (Place < Around.Count) then
      TMenuItem(Item).MenuIndex := Place;
  end
  else if Item is TCustomPage then
  begin
    Place := TCustomPage(Item).PageIndex + Step;
    if (Place >= 0) and (Place < TCustomTabControl(TCustomPage(Item).Parent).PageCount) then
      TCustomPage(Item).PageIndex := Place;
  end
  else if Item is TContainedAction then
  begin
    Place := TContainedAction(Item).Index + Step;
    if (Place >= 0) and (Place < TContainedAction(Item).ActionList.ActionCount) then
      TContainedAction(Item).Index := Place;
  end;
end;

procedure TFormModel.ShowPage(const AName: string; X, Y: Integer);
var
  Item: TComponent;
  Index: Integer;
begin
  Item := Component(AName);
  if Item is TCustomPage then
    TCustomTabControl(TCustomPage(Item).Parent).PageIndex := TCustomPage(Item).PageIndex
  else if Item is TPageControl then
  begin
    Index := TPageControl(Item).IndexOfPageAt(X, Y);
    if Index >= 0 then
      TPageControl(Item).PageIndex := Index;
  end;
end;

{ Copying }

function TFormModel.CopyText(Names: TJSONArray): string;
var
  i, j: Integer;
  Node, Other: TFormNode;
  Inside: Boolean;
begin
  Result := '';
  for i := 0 to Names.Count - 1 do
  begin
    Node := FDoc.Find(Names.Strings[i]);
    if (Node = nil) or (Node = FDoc) then
      Continue;
    Inside := False;
    for j := 0 to Names.Count - 1 do
    begin
      Other := FDoc.Find(Names.Strings[j]);
      if (Other <> nil) and (Other <> Node) and (Other <> FDoc) and (Other.Find(Node.Name) <> nil) then
        Inside := True;
    end;
    if not Inside then
      Result := Result + Node.AsText;
  end;
end;

{ Adds objects to the form file and loads that again }
procedure TFormModel.Paste(const Objects, Parent: string; Offset: Integer; Added: TStrings);
var
  List: TFPObjectList;
  Target: TFormNode;
  i: Integer;
  Renamed: TStringList;
  Source: string;

  procedure GiveName(Node: TFormNode);
  var
    New: string;
    j: Integer;
  begin
    New := Node.Name;
    if (New = '') or (FTaken.IndexOf(New) >= 0) or (FDoc.Find(New) <> nil) then
    begin
      New := UniqueName(Node.ClassTitle);
      if Node.Prop('Caption') = QuoteFormString(Node.Name) then
        Node.SetProp('Caption', QuoteFormString(New));
      Renamed.Values[Node.Name] := New;
      Node.Name := New;
    end;
    Added.Add(Node.Name + '=' + Node.ClassTitle);
    FTaken.Add(Node.Name);
    if Node.Kind <> 'inline' then
      for j := 0 to Node.Count - 1 do
        GiveName(Node[j]);
  end;

  procedure PointToNew(Node: TFormNode);
  var
    j: Integer;
    New: string;
  begin
    for j := 0 to High(Node.Props) do
    begin
      New := Renamed.Values[Node.Prop(Node.Props[j].Name)];
      if New <> '' then
        Node.SetProp(Node.Props[j].Name, New);
    end;
    for j := 0 to Node.Count - 1 do
      PointToNew(Node[j]);
  end;

begin
  List := ParseObjects(Objects);
  Renamed := TStringList.Create;
  try
    Target := FDoc.Find(Parent);
    if Target = nil then
      Target := FDoc;
    for i := 0 to List.Count - 1 do
      with TFormNode(List[i]) do
        if Prop('Left') <> '' then
        begin
          SetProp('Left', IntToStr(StrToIntDef(Prop('Left'), 0) + Offset));
          SetProp('Top', IntToStr(StrToIntDef(Prop('Top'), 0) + Offset));
        end;
    List.OwnsObjects := False;
    FTaken.Clear;
    for i := 0 to List.Count - 1 do
      GiveName(TFormNode(List[i]));
    for i := 0 to List.Count - 1 do
      Target.Add(TFormNode(List[i]));
    FTaken.Clear;
    for i := 0 to List.Count - 1 do
      PointToNew(TFormNode(List[i]));
  finally
    Renamed.Free;
    List.Free;
  end;
  Source := FDoc.AsText;
  Load(Source, FAncestor);
end;

end.
