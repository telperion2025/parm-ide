{ A picture of the form as its controls draw themselves, in PNG }
unit FormPicture;

{$mode objfpc}{$H+}
{$ifdef LCLCocoa}{$modeswitch objectivec1}{$endif}

interface

uses
  Classes, SysUtils, Controls, Forms;

// Takes the program out of the user's sight: no icon in the Dock
procedure StayHidden;
procedure HideWindow(Form: TForm);
function DrawForm(Form: TWinControl; out Scale: Double): TBytes;

implementation

uses
  {$ifdef LCLCocoa}CocoaAll, CocoaPrivate{$endif}
  {$ifdef LCLQt5}Types, qt5, qtobjects, qtwidgets, Graphics, LCLIntf, LCLType{$endif};

{$ifdef LCLCocoa}
procedure StayHidden;
begin
  NSApplication.sharedApplication.setActivationPolicy(NSApplicationActivationPolicyAccessory);
end;

procedure HideWindow(Form: TForm);
var
  Window: NSWindow;
begin
  Window := NSView(Form.Handle).window;
  Window.setAlphaValue(0);
  Window.setIgnoresMouseEvents(True);
  Window.setExcludedFromWindowsMenu(True);
end;

function DrawForm(Form: TWinControl; out Scale: Double): TBytes;
var
  View: NSView;
  Picture: NSBitmapImageRep;
  Former: NSAppearance;
  Data: NSData;
  Area: NSRect;
begin
  Result := nil;
  View := NSView(Form.Handle).lclContentView;
  Area := View.bounds;
  Picture := View.bitmapImageRepForCachingDisplayInRect(Area);
  if Picture = nil then
    raise Exception.Create('macOS gave no picture of the form');
  View.cacheDisplayInRect_toBitmapImageRep(Area, Picture);
  Scale := Picture.pixelsWide / Area.size.width;
  // The window paints the background, not the view, and it is dark when the Mac is
  Former := NSAppearance.currentAppearance;
  NSGraphicsContext.classSaveGraphicsState;
  NSAppearance.setCurrentAppearance(View.effectiveAppearance);
  NSGraphicsContext.setCurrentContext(NSGraphicsContext.graphicsContextWithBitmapImageRep(Picture));
  View.window.backgroundColor.set_;
  NSRectFillUsingOperation(NSMakeRect(0, 0, Area.size.width, Area.size.height), NSCompositeDestinationOver);
  NSGraphicsContext.classRestoreGraphicsState;
  NSAppearance.setCurrentAppearance(Former);
  Data := Picture.representationUsingType_properties(NSPNGFileType, NSDictionary.dictionary);
  SetLength(Result, Data.length);
  Data.getBytes_length(@Result[0], Data.length);
end;
{$else}
{$ifdef LCLQt5}
procedure StayHidden;
begin
  // the program runs on Qt's offscreen platform, so there is nothing to hide
end;

procedure HideWindow(Form: TForm);
begin
end;

function DrawForm(Form: TWinControl; out Scale: Double): TBytes;
var
  Widget: QWidgetH;
  Picture: TBitmap;
  Image: QImageH;
  Pixels: QPixmapH;
  Whole: QRegionH;
  Size: TSize;
  Offset: TQtPoint;
  Png: TPortableNetworkGraphic;
  Stream: TBytesStream;
begin
  Scale := 1;
  Widget := TQtWidget(Form.Handle).GetContainerWidget;
  Size := Types.Size(QWidget_width(Widget), QWidget_height(Widget));
  Pixels := QPixmap_create(PSize(@Size));
  Picture := TBitmap.Create;
  Png := TPortableNetworkGraphic.Create;
  Stream := TBytesStream.Create;
  try
    Offset := QtPoint(0, 0);
    Whole := QRegion_create(0, 0, Size.cx, Size.cy);
    QWidget_render(Widget, QPaintDeviceH(Pixels), @Offset, Whole, QWidgetDrawWindowBackground or QWidgetDrawChildren);
    QRegion_destroy(Whole);
    Image := QImage_create();
    QPixmap_toImage(Pixels, Image);
    Picture.Handle := HBITMAP(TQtImage.Create(Image));
    Png.Assign(Picture);
    Png.SaveToStream(Stream);
    Result := Copy(Stream.Bytes, 0, Stream.Size);
  finally
    Stream.Free;
    Png.Free;
    Picture.Free;
    QPixmap_destroy(Pixels);
  end;
end;
{$else}
{$fatal The designer needs the Cocoa or the Qt 5 version of Lazarus's controls}
{$endif}
{$endif}

end.
