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

static BOOL post(pid_t pid,CGWindowID wid,CGRect frame,CGEventType type, CGPoint point) {
  NSEvent *mouse=[NSEvent mouseEventWithType:(NSEventType)type
      location:NSMakePoint(point.x-frame.origin.x,CGRectGetMaxY(frame)-point.y)
      modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:wid
      context:nil eventNumber:1 clickCount:1 pressure:type==kCGEventLeftMouseUp?0:1];
  if(!mouse.CGEvent)return NO;
  CGEventRef event=CGEventCreateCopy(mouse.CGEvent);
  if(!event)return NO;
  // macOS needs both the AppKit window number (field 51) and a local point.
  // The setter is not public. Fail closed if unavailable, never post globally.
  typedef void (*SetWindowLocation)(CGEventRef, CGFloat, CGFloat);
  SetWindowLocation setLocal = (SetWindowLocation)dlsym(RTLD_DEFAULT, "CGEventSetWindowLocation");
  if (!setLocal){CFRelease(event);return NO;}
  CGEventSetLocation(event,point);
  setLocal(event,point.x-frame.origin.x,point.y-frame.origin.y);
  CGEventSetIntegerValueField(event,(CGEventField)51,wid);
  CGEventSetIntegerValueField(event,kCGMouseEventWindowUnderMousePointer,wid);
  CGEventSetIntegerValueField(event,kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent,wid);
  CGEventPostToPid(pid,event);
  CFRelease(event);
  return YES;
}

int KitePointer(pid_t pid,CGWindowID wid,CGRect frame,double *coords,size_t count) {
  if (count!=2 && count!=4) return 0;
  CGRect safe=CGRectInset(frame,4,4);
  safe.origin.y+=48;
  safe.size.height-=48;
  if (safe.size.height<=0 || safe.size.width<=0) return 0;
  CGPoint start=CGPointMake(frame.origin.x+coords[0],frame.origin.y+coords[1]);
  CGPoint end=count==2 ? start : CGPointMake(frame.origin.x+coords[2],frame.origin.y+coords[3]);
  if (!CGRectContainsPoint(safe,start) || !CGRectContainsPoint(safe,end)) return 0;
  CGRect path=CGRectMake(MIN(start.x,end.x)-1,MIN(start.y,end.y)-1,
                         fabs(end.x-start.x)+2,fabs(end.y-start.y)+2);
  if(CGEventSourceButtonState(kCGEventSourceStateCombinedSessionState,kCGMouseButtonLeft))return 0;
  if(!verify(pid,wid,frame,path)||!post(pid,wid,frame,kCGEventLeftMouseDown,start))return 0;
  CGPoint current=start;
  BOOL complete=YES;
  if (count==4) {
    for(int i=1;i<=20;i++){
      [NSThread sleepForTimeInterval:0.012];
      if(!verify(pid,wid,frame,path)){complete=NO;break;}
      current=CGPointMake(start.x+(end.x-start.x)*i/20,start.y+(end.y-start.y)*i/20);
      if(!post(pid,wid,frame,kCGEventLeftMouseDragged,current)){complete=NO;break;}
    }
  }
  return post(pid,wid,frame,kCGEventLeftMouseUp,current)&&complete?1:-1;
}
