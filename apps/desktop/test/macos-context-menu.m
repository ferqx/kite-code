// Loaded only by the isolated Electron driver. AppKit menus have no DOM nodes.
#import <AppKit/AppKit.h>
#define NAPI_VERSION 8
#include "node_api.h"

static NSString *choice;
static NSString *receipt;

static napi_value observe(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1], result;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc) {
    char label[1024];
    if (napi_get_value_string_utf8(env, argv[0], label, sizeof(label), NULL) != napi_ok) {
      napi_throw_type_error(env, NULL, "Expected a menu title or an empty string to cancel");
      return NULL;
    }
    choice = [NSString stringWithUTF8String:label];
    receipt = nil;
  }
  napi_create_string_utf8(env, (receipt ?: @"").UTF8String, NAPI_AUTO_LENGTH, &result);
  return result;
}

NAPI_MODULE_INIT() {
  [NSNotificationCenter.defaultCenter addObserverForName:NSMenuDidBeginTrackingNotification
      object:nil queue:nil usingBlock:^(NSNotification *notice) {
    if (!choice) return;
    NSMenu *menu = notice.object;
    NSString *title = choice;
    choice = nil;
    // Let AppKit finish displaying the actual menu before inspecting and dismissing it.
    NSTimer *timer = [NSTimer timerWithTimeInterval:0.1 repeats:NO block:^(NSTimer *timer) {
      NSMutableArray *items = [NSMutableArray array];
      NSMutableArray *visible = [menu.itemArray mutableCopy];
      for (NSMenuItem *parent in menu.itemArray)
        if (parent.submenu) [visible addObjectsFromArray:parent.submenu.itemArray];
      NSMenuItem *chosen = nil;
      for (NSMenuItem *item in visible) {
        if (!item.submenu && title.length && [item.title isEqualToString:title]) chosen = item;
        if (item.isSeparatorItem) continue;
        NSImage *icon = item.image;
        BOOL standard = NO, retina = NO;
        for (NSImageRep *rep in icon.representations) {
          if (rep.pixelsWide == 16 && rep.pixelsHigh == 16) standard = YES;
          if (rep.pixelsWide == 32 && rep.pixelsHigh == 32) retina = YES;
        }
        BOOL valid = icon.isTemplate && NSEqualSizes(icon.size, NSMakeSize(16, 16)) &&
                     standard && retina;
        [items addObject:@{@"label":item.title, @"nested":@(item.menu != menu), @"enabled":@(item.enabled),
                           @"hasIcon":@(valid), @"template":@(icon.isTemplate),
                           @"size":NSStringFromSize(icon.size), @"1x":@(standard), @"2x":@(retina),
                           @"checked":@((BOOL)(item.state == NSControlStateValueOn))}];
      }
      NSData *data = [NSJSONSerialization dataWithJSONObject:items options:0 error:nil];
      if (chosen.enabled)
        [chosen.menu performActionForItemAtIndex:[chosen.menu indexOfItem:chosen]];
      [menu cancelTracking];
      receipt = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    }];
    [NSRunLoop.mainRunLoop addTimer:timer forMode:NSEventTrackingRunLoopMode];
    [NSRunLoop.mainRunLoop addTimer:timer forMode:NSRunLoopCommonModes];
  }];
  napi_value probe;
  napi_create_function(env, "observe", NAPI_AUTO_LENGTH, observe, NULL, &probe);
  return probe;
}
