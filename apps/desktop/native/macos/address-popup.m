// Root owns the text field and IME. AppKit owns the non-key child panel
// above both Root and the independent page WebContentsView.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>
#include <math.h>
#include <string.h>
#define NAPI_VERSION 8
#include "node_api.h"

static const CGFloat rowHeight = 32, padding = 5, gap = 5;
static const NSUInteger limit = 6;
static const char panelKey;

@interface KiteAddressRow : NSButton
@property(nonatomic) BOOL emphasized;
@property(nonatomic) BOOL pressed;
@end

@interface KiteAddressPanel : NSPanel
@property(nonatomic) napi_threadsafe_function pick;
@property(nonatomic) NSInteger active;
@property(nonatomic, copy) NSArray<KiteAddressRow *> *rows;
- (void)highlight:(NSInteger)index;
- (void)dismiss;
@end

@implementation KiteAddressRow
- (instancetype)initWithFrame:(NSRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.bordered = NO;
    self.refusesFirstResponder = YES;
    self.focusRingType = NSFocusRingTypeNone;
    self.font = [NSFont menuFontOfSize:0];
    NSImage *icon = [NSImage imageWithSystemSymbolName:@"clock.arrow.circlepath"
                              accessibilityDescription:nil];
    if (icon) {
      NSImageView *image = [NSImageView imageViewWithImage:icon];
      image.contentTintColor = NSColor.secondaryLabelColor;
      image.frame = NSMakeRect(11, (rowHeight - 15) / 2, 15, 15);
      [self addSubview:image];
    }
    [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect
        options:NSTrackingInVisibleRect | NSTrackingMouseEnteredAndExited | NSTrackingActiveInActiveApp
        owner:self userInfo:nil]];
  }
  return self;
}
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (NSView *)hitTest:(NSPoint)point { return [super hitTest:point] ? self : nil; }
- (void)mouseEntered:(NSEvent *)event {
  [(KiteAddressPanel *)self.window highlight:self.tag];
}
- (void)mouseExited:(NSEvent *)event {
  KiteAddressPanel *panel = (KiteAddressPanel *)self.window;
  [panel highlight:panel.active];
}
- (void)mouseDown:(NSEvent *)event { self.pressed = YES; }
- (void)mouseUp:(NSEvent *)event {
  BOOL choose = self.pressed && !self.hidden &&
      NSPointInRect([self convertPoint:event.locationInWindow fromView:nil], self.bounds);
  self.pressed = NO;
  if (choose) [self sendAction:self.action to:self.target];
}
- (void)drawRect:(NSRect)dirty {
  if (self.emphasized) {
    [[NSColor.labelColor colorWithAlphaComponent:0.09] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 0, 1)
                                    xRadius:6 yRadius:6] fill];
  }
  NSMutableParagraphStyle *style = [[NSMutableParagraphStyle alloc] init];
  style.lineBreakMode = NSLineBreakByTruncatingTail;
  NSDictionary *attributes = @{ NSFontAttributeName:self.font,
    NSForegroundColorAttributeName:NSColor.labelColor, NSParagraphStyleAttributeName:style };
  CGFloat height = ceil([self.title sizeWithAttributes:attributes].height);
  [self.title drawInRect:NSMakeRect(36, (rowHeight - height) / 2, NSWidth(self.bounds) - 47, height)
          withAttributes:attributes];
}
@end

@implementation KiteAddressPanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
- (instancetype)initForWindow:(NSWindow *)owner {
  if ((self = [super initWithContentRect:NSZeroRect
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO])) {
    self.releasedWhenClosed = NO;
    self.hidesOnDeactivate = YES;
    self.becomesKeyOnlyIfNeeded = YES;
    self.opaque = NO;
    self.backgroundColor = NSColor.clearColor;
    self.hasShadow = YES;
    self.animationBehavior = NSWindowAnimationBehaviorNone;
    self.collectionBehavior = NSWindowCollectionBehaviorFullScreenAuxiliary |
                              NSWindowCollectionBehaviorIgnoresCycle;
    NSVisualEffectView *content = [[NSVisualEffectView alloc] initWithFrame:NSZeroRect];
    content.material = NSVisualEffectMaterialMenu;
    content.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    content.state = NSVisualEffectStateActive;
    content.wantsLayer = YES;
    content.layer.cornerRadius = 10;
    content.layer.masksToBounds = YES;
    self.contentView = content;
    NSMutableArray *rows = [NSMutableArray arrayWithCapacity:limit];
    for (NSUInteger i = 0; i < limit; i++) {
      KiteAddressRow *row = [[KiteAddressRow alloc] initWithFrame:NSZeroRect];
      row.tag = i;
      row.target = self;
      row.action = @selector(selectRow:);
      [rows addObject:row];
      [content addSubview:row];
    }
    self.rows = rows;
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(ownerClosed:)
        name:NSWindowWillCloseNotification object:owner];
  }
  return self;
}
- (void)ownerClosed:(NSNotification *)note { [self dismiss]; }
- (void)dismiss {
  [NSNotificationCenter.defaultCenter removeObserver:self];
  if (self.pick) {
    napi_release_threadsafe_function(self.pick, napi_tsfn_release);
    self.pick = NULL;
  }
  NSWindow *owner = self.parentWindow;
  [self orderOut:nil];
  [owner removeChildWindow:self];
  [self close];
  if (owner) objc_setAssociatedObject(owner, &panelKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}
- (void)highlight:(NSInteger)index {
  for (KiteAddressRow *row in self.rows) {
    row.emphasized = row.tag == index;
    row.needsDisplay = YES;
  }
}
- (void)selectRow:(KiteAddressRow *)row {
  if (!row.hidden && self.pick && self.parentWindow.isKeyWindow)
    napi_call_threadsafe_function(self.pick, (void *)(intptr_t)row.tag, napi_tsfn_nonblocking);
}
- (void)showForWindow:(NSWindow *)owner frame:(NSRect)frame dark:(BOOL)dark
              entries:(NSArray<NSString *> *)entries active:(NSInteger)active
                 pick:(napi_threadsafe_function)pick {
  if (self.pick) napi_release_threadsafe_function(self.pick, napi_tsfn_release);
  self.pick = pick;
  self.active = active;
  NSAppearanceName appearance = dark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua;
  if (![self.appearance.name isEqualToString:appearance])
    self.appearance = [NSAppearance appearanceNamed:appearance];
  if (!NSEqualRects(self.frame, frame)) [self setFrame:frame display:NO];
  for (NSUInteger i = 0; i < limit; i++) {
    KiteAddressRow *row = self.rows[i];
    row.pressed = NO;
    row.hidden = i >= entries.count;
    row.title = row.hidden ? @"" : entries[i];
    if (row.hidden) continue;
    CGFloat y = padding + (self.contentView.isFlipped ? i : entries.count - i - 1) * rowHeight;
    row.frame = NSMakeRect(padding, y, NSWidth(frame) - 2 * padding, rowHeight);
  }
  [self highlight:active];
  if (!self.parentWindow) [owner addChildWindow:self ordered:NSWindowAbove];
  if (!self.visible) [self orderFront:nil];
}
@end

// getNativeWindowHandle() is a pointer to Electron's content NSView. Match it
// against live AppKit objects before doing any coordinate or child-window work.
static NSWindow *ownerWindow(napi_env env, napi_value buffer) {
  bool isBuffer = false;
  void *bytes = NULL, *address = NULL;
  size_t size = 0;
  if (napi_is_buffer(env, buffer, &isBuffer) != napi_ok || !isBuffer ||
      napi_get_buffer_info(env, buffer, &bytes, &size) != napi_ok || size != sizeof(address))
    return nil;
  memcpy(&address, bytes, size);
  for (NSWindow *window in NSApp.windows)
    if (address && (__bridge void *)window.contentView == address) return window;
  return nil;
}

static BOOL integer(napi_env env, napi_value object, const char *key, int low, int high, int *out) {
  napi_value value;
  double number;
  if (napi_get_named_property(env, object, key, &value) != napi_ok ||
      napi_get_value_double(env, value, &number) != napi_ok || !isfinite(number) ||
      number < low || number > high || floor(number) != number) return NO;
  *out = (int)number;
  return YES;
}

static NSRect popupFrame(NSView *view, NSRect field, NSUInteger count) {
  // Root coordinates are zoom-adjusted points from the top left, including
  // the titlebar on a full-size content view. AppKit handles Retina scaling.
  field.origin.x += NSMinX(view.bounds);
  field.origin.y = view.isFlipped ? NSMinY(view.bounds) + NSMinY(field)
                                  : NSMaxY(view.bounds) - NSMaxY(field);
  NSRect anchor = [view.window convertRectToScreen:[view convertRect:field toView:nil]];
  NSScreen *screen = view.window.screen;
  for (NSScreen *candidate in NSScreen.screens) {
    if (NSPointInRect(NSMakePoint(NSMidX(anchor), NSMidY(anchor)), candidate.frame)) {
      screen = candidate;
      break;
    }
  }
  if (!screen) return NSZeroRect;
  NSRect work = screen.visibleFrame;
  CGFloat width = MIN(NSWidth(work), MAX(180, NSWidth(anchor)));
  CGFloat height = count * rowHeight + 2 * padding;
  CGFloat x = MIN(MAX(NSMinX(work), NSMinX(anchor)), NSMaxX(work) - width);
  CGFloat y = NSMinY(anchor) - height - gap;
  if (y < NSMinY(work)) y = NSMaxY(anchor) + gap;
  if (y < NSMinY(work) || y + height > NSMaxY(work)) return NSZeroRect;
  return NSMakeRect(x, y, width, height);
}

static void deliver(napi_env env, napi_value callback, void *context, void *data) {
  if (!env || !callback) return;
  napi_value receiver, index;
  if (napi_get_undefined(env, &receiver) == napi_ok &&
      napi_create_int32(env, (int32_t)(intptr_t)data, &index) == napi_ok)
    napi_call_function(env, receiver, callback, 1, &index, NULL);
}

static BOOL update(napi_env env, napi_callback_info info) {
  napi_value args[4], rows, appearance, name;
  size_t argc = 4;
  if (!NSThread.isMainThread ||
      napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||
      (argc != 1 && argc != 3)) return NO;
  NSWindow *owner = ownerWindow(env, args[0]);
  if (!owner) return NO;
  KiteAddressPanel *panel = objc_getAssociatedObject(owner, &panelKey);
  if (argc == 1) {
    [panel dismiss];
    return YES;
  }

  uint32_t count;
  bool dark, array;
  int active, x, y, width, height;
  if (!owner.isKeyWindow || !owner.isVisible || owner.isMiniaturized ||
      napi_get_named_property(env, args[1], "entries", &rows) != napi_ok ||
      napi_is_array(env, rows, &array) != napi_ok || !array ||
      napi_get_array_length(env, rows, &count) != napi_ok || count == 0 || count > limit ||
      napi_get_named_property(env, args[1], "dark", &appearance) != napi_ok ||
      napi_get_value_bool(env, appearance, &dark) != napi_ok ||
      !integer(env, args[1], "active", -1, (int)count - 1, &active) ||
      !integer(env, args[1], "x", 0, 65536, &x) || !integer(env, args[1], "y", 0, 65536, &y) ||
      !integer(env, args[1], "width", 1, 65536, &width) ||
      !integer(env, args[1], "height", 1, 65536, &height)) return NO;
  NSRect frame = popupFrame(owner.contentView, NSMakeRect(x, y, width, height), count);
  if (NSIsEmptyRect(frame)) return NO;
  NSMutableArray<NSString *> *entries = [NSMutableArray arrayWithCapacity:count];
  for (uint32_t i = 0; i < count; i++) {
    napi_value item;
    size_t length;
    char16_t text[2049];
    if (napi_get_element(env, rows, i, &item) != napi_ok ||
        napi_get_value_string_utf16(env, item, NULL, 0, &length) != napi_ok ||
        !length || length > 2048 ||
        napi_get_value_string_utf16(env, item, text, 2049, &length) != napi_ok) return NO;
    for (size_t j = 0; j < length; j++) if (text[j] < 32) return NO;
    [entries addObject:[NSString stringWithCharacters:text length:length]];
  }
  if (!panel) panel = [[KiteAddressPanel alloc] initForWindow:owner];
  if (!panel) return NO;

  // Return only the index and never call V8 from AppKit's mouse event stack.
  napi_threadsafe_function pick;
  if (napi_create_string_utf8(env, "KiteAddressSuggestions", NAPI_AUTO_LENGTH, &name) != napi_ok ||
      napi_create_threadsafe_function(env, args[2], NULL, name, 1, 1, NULL, NULL, NULL,
                                      deliver, &pick) != napi_ok) return NO;
  if (napi_unref_threadsafe_function(env, pick) != napi_ok) {
    napi_release_threadsafe_function(pick, napi_tsfn_release);
    return NO;
  }
  objc_setAssociatedObject(owner, &panelKey, panel, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  [panel showForWindow:owner frame:frame dark:dark entries:entries active:active pick:pick];
  if (!panel.isVisible || panel.parentWindow != owner || !owner.isKeyWindow) {
    [panel dismiss];
    return NO;
  }
  return YES;
}

static napi_value addressSuggestions(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value result;
    return napi_get_boolean(env, update(env, info), &result) == napi_ok ? result : NULL;
  }
}

extern napi_value computerPreview(napi_env, napi_callback_info);
NAPI_MODULE_INIT() {
  napi_value preview;
  if (napi_create_function(env, "computerPreview", NAPI_AUTO_LENGTH, computerPreview,
                           NULL, &preview) != napi_ok ||
      napi_set_named_property(env, exports, "computerPreview", preview) != napi_ok) return NULL;
  napi_value method;
  if (napi_create_function(env, "addressSuggestions", NAPI_AUTO_LENGTH, addressSuggestions,
                           NULL, &method) != napi_ok ||
      napi_set_named_property(env, exports, "addressSuggestions", method) != napi_ok) return NULL;
  return exports;
}
