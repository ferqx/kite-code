// Window-directed delivery only. Never move, save/restore or grab the user's cursor.
// Recheck the target during a drag and release in the same process on interruption.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <dlfcn.h>

static BOOL verify(pid_t pid, CGWindowID wid, CGRect frame, CGRect path) {
  NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
  if (!app || app.terminated || !AXIsProcessTrusted()) return NO;
  NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
      kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
  for (NSDictionary *window in windows) {
    CGRect rect;
    if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(id)kCGWindowBounds], &rect)) return NO;
    if ([window[(id)kCGWindowNumber] unsignedIntValue] == wid)
      return [window[(id)kCGWindowOwnerPID] intValue] == pid && CGRectEqualToRect(rect,frame);
    if ([window[(id)kCGWindowAlpha] doubleValue] <= 0 || !CGRectIntersectsRect(path,rect)) continue;
    // A different process cannot receive a PID-directed event. But a sheet
    // or another window of this process must never become an accidental target.
    if ([window[(id)kCGWindowOwnerPID] intValue] == pid) return NO;
  }
  return NO;
}

static BOOL route(pid_t pid, CGWindowID wid, CGRect frame, CGPoint point, CGEventRef event) {
  if(!event)return NO;
  // macOS needs both the AppKit window number (field 51) and a local point.
  // The setter is not public. Fail closed if unavailable, never post globally.
  typedef void (*SetWindowLocation)(CGEventRef, CGFloat, CGFloat);
  SetWindowLocation setLocal = (SetWindowLocation)dlsym(RTLD_DEFAULT, "CGEventSetWindowLocation");
  if (!setLocal){CFRelease(event);return NO;}
  CGEventSetFlags(event,0);
  CGEventSetLocation(event,point);
  setLocal(event,point.x-frame.origin.x,point.y-frame.origin.y);
  CGEventSetIntegerValueField(event,(CGEventField)51,wid);
  CGEventSetIntegerValueField(event,kCGMouseEventWindowUnderMousePointer,wid);
  CGEventSetIntegerValueField(event,kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent,wid);
  CGEventPostToPid(pid,event);
  CFRelease(event);
  return YES;
}

static BOOL post(pid_t pid,CGWindowID wid,CGRect frame,CGEventType type, CGPoint point, NSInteger clicks) {
  NSEvent *mouse=[NSEvent mouseEventWithType:(NSEventType)type
      location:NSMakePoint(point.x-frame.origin.x,CGRectGetMaxY(frame)-point.y)
      modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:wid
      context:nil eventNumber:1 clickCount:clicks pressure:(type==kCGEventLeftMouseUp || type==kCGEventRightMouseUp)?0:1];
  if(!mouse.CGEvent)return NO;
  CGEventRef event=CGEventCreateCopy(mouse.CGEvent);
  return route(pid,wid,frame,point,event);
}

// Keyboard events lack a reliable background window target. Only use the
// already focused, non-secure control in the approved foreground window.
static id attribute(AXUIElementRef element,CFStringRef name) {
  CFTypeRef value=NULL;
  if (AXUIElementCopyAttributeValue(element,name,&value)!=kAXErrorSuccess) return nil;
  return CFBridgingRelease(value);
}

static BOOL focused(pid_t pid, CGWindowID wid) {
  typedef AXError (*GetWindow)(AXUIElementRef, CGWindowID *);
  GetWindow getWindow=(GetWindow)dlsym(RTLD_DEFAULT,"_AXUIElementGetWindow");
  if (!getWindow || NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier!=pid) return NO;
  AXUIElementRef app=AXUIElementCreateApplication(pid);
  if (!app) return NO;
  AXUIElementSetMessagingTimeout(app,0.25);
  id window=attribute(app,kAXFocusedWindowAttribute);
  id control=attribute(app,kAXFocusedUIElementAttribute);
  CFRelease(app);
  CGWindowID idNumber=0;
  if (!window || !control || CFGetTypeID((__bridge CFTypeRef)window)!=AXUIElementGetTypeID() ||
      CFGetTypeID((__bridge CFTypeRef)control)!=AXUIElementGetTypeID() ||
      getWindow((__bridge AXUIElementRef)window,&idNumber)!=kAXErrorSuccess || idNumber!=wid) return NO;
  AXUIElementRef element=(__bridge AXUIElementRef)control;
  AXUIElementSetMessagingTimeout(element,0.25);
  id role=attribute(element,kAXRoleAttribute);
  if (!role || [role isEqual:@"AXSecureTextField"] ||
      [attribute(element,kAXSubroleAttribute) isEqual:@"AXSecureTextField"]) return NO;
  if (!CFEqual((__bridge CFTypeRef)window,element) &&
      ![attribute(element,kAXWindowAttribute) isEqual:window]) return NO;
  if (![attribute((__bridge AXUIElementRef)window,kAXMainAttribute) boolValue]) return NO;
  return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier==pid;
}

static int press(pid_t pid,CGWindowID wid,CGRect frame,NSString *key) {
  NSNumber *code=@{@"ArrowLeft":@123,@"ArrowRight":@124,@"ArrowDown":@125,@"ArrowUp":@126,
    @"Home":@115,@"End":@119,@"PageUp":@116,@"PageDown":@121,@"Meta+F":@3,
    @"Meta+A":@0,@"Meta+Plus":@24,@"Meta+Minus":@27,@"Meta+0":@29}[key];
  if (!code || !verify(pid,wid,frame,frame)) return 0;
  CGEventRef down=CGEventCreateKeyboardEvent(NULL,code.unsignedShortValue,true);
  CGEventRef up=CGEventCreateKeyboardEvent(NULL,code.unsignedShortValue,false);
  int result=0;
  if (down && up) {
    NSString *expected=@{@"Meta+F":@"f",@"Meta+A":@"a",@"Meta+Plus":@"=",@"Meta+Minus":@"-",@"Meta+0":@"0"}[key];
    CGEventSetFlags(down,0);
    // A positional shortcut can mean a different command on another layout.
    if ((!expected || [[[NSEvent eventWithCGEvent:down] charactersIgnoringModifiers].lowercaseString isEqual:expected]) &&
        focused(pid,wid) && !(CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState) &
          (kCGEventFlagMaskShift|kCGEventFlagMaskControl|kCGEventFlagMaskAlternate|kCGEventFlagMaskCommand))) {
      CGEventFlags flags=expected?kCGEventFlagMaskCommand:0;
      CGEventSetFlags(down,flags);
      CGEventSetFlags(up,flags);
      CGEventSetIntegerValueField(down,(CGEventField)51,wid);
      CGEventSetIntegerValueField(up,(CGEventField)51,wid);
      CGEventPostToPid(pid,down);
      CGEventPostToPid(pid,up);
      result=1;
    }
  }
  if (down) CFRelease(down);
  if (up) CFRelease(up);
  return result;
}

int KitePointer(pid_t pid,CGWindowID wid,CGRect frame,double *coords,NSString *action) {
  if (CGEventSourceButtonState(kCGEventSourceStateCombinedSessionState,kCGMouseButtonLeft) ||
      CGEventSourceButtonState(kCGEventSourceStateCombinedSessionState,kCGMouseButtonRight)) return 0;
  if ([action hasPrefix:@"press:"]) return press(pid,wid,frame,[action substringFromIndex:6]);
  BOOL drag=[action isEqual:@"drag"],right=[action isEqual:@"rightClick"];
  NSInteger durationMs=240,releaseDelayMs=0;
  if ([action hasPrefix:@"drag:"]) {
    NSArray<NSString *> *parts=[action componentsSeparatedByString:@":"];
    if(parts.count!=3)return 0;
    durationMs=parts[1].integerValue;
    releaseDelayMs=parts[2].integerValue;
    if(durationMs<120 || durationMs>1000 || releaseDelayMs<0 || releaseDelayMs>500 ||
       ![action isEqual:[NSString stringWithFormat:@"drag:%ld:%ld",(long)durationMs,(long)releaseDelayMs]])return 0;
    drag=YES;
  }
  NSInteger clicks=[action isEqual:@"tripleClick"]?3:([action isEqual:@"doubleClick"]?2:1);
  BOOL scroll=[action isEqual:@"scroll"];
  if (!drag && !right && clicks==1 && !scroll && ![action isEqual:@"point"]) return 0;
  CGRect safe=CGRectInset(frame,4,4);
  safe.origin.y+=48;
  safe.size.height-=48;
  if (safe.size.height<=0 || safe.size.width<=0) return 0;
  CGPoint start=CGPointMake(frame.origin.x+coords[0],frame.origin.y+coords[1]);
  CGPoint end=!drag ? start : CGPointMake(frame.origin.x+coords[2],frame.origin.y+coords[3]);
  if (!CGRectContainsPoint(safe,start) || !CGRectContainsPoint(safe,end)) return 0;
  CGRect path=CGRectMake(MIN(start.x,end.x)-1,MIN(start.y,end.y)-1,
                         fabs(end.x-start.x)+2,fabs(end.y-start.y)+2);
  if (!verify(pid,wid,frame,path)) return 0;
  if (scroll) {
    if ((coords[2]==0 && coords[3]==0) || fabs(coords[2])+fabs(coords[3])>2000 ||
        trunc(coords[2])!=coords[2] || trunc(coords[3])!=coords[3]) return 0;
    return route(pid,wid,frame,start,CGEventCreateScrollWheelEvent(NULL,kCGScrollEventUnitPixel,
        2,(int32_t)coords[3],(int32_t)coords[2]))?1:0;
  }
  if(!post(pid,wid,frame,right?kCGEventRightMouseDown:kCGEventLeftMouseDown,start,1))return 0;
  CGPoint current=start;
  BOOL complete=YES;
  if (drag) {
    const NSTimeInterval started=NSProcessInfo.processInfo.systemUptime;
    for(int i=1;i<=20;i++){
      NSTimeInterval wait=started+durationMs*i/20000.0-NSProcessInfo.processInfo.systemUptime;
      if(wait>0)[NSThread sleepForTimeInterval:wait];
      if(!verify(pid,wid,frame,path)){complete=NO;break;}
      current=CGPointMake(start.x+(end.x-start.x)*i/20,start.y+(end.y-start.y)*i/20);
      if(!post(pid,wid,frame,kCGEventLeftMouseDragged,current,1)){complete=NO;break;}
    }
    for(NSInteger left=releaseDelayMs;complete && left>0;left-=25){
      [NSThread sleepForTimeInterval:MIN(left,25)/1000.0];
      if(!verify(pid,wid,frame,path))complete=NO;
    }
  }
  if (!post(pid,wid,frame,right?kCGEventRightMouseUp:kCGEventLeftMouseUp,current,1) || !complete) return -1;
  for (NSInteger count=2;count<=clicks;count++) {
    [NSThread sleepForTimeInterval:0.05];
    if (!verify(pid,wid,frame,path) || !post(pid,wid,frame,kCGEventLeftMouseDown,start,count) ||
        !post(pid,wid,frame,kCGEventLeftMouseUp,start,count)) return -1;
  }
  return 1;
}
