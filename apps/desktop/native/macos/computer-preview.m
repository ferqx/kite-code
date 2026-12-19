#include <string.h>
#include <math.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreImage/CoreImage.h>
#define NAPI_VERSION 8
#include "node_api.h"

// Main owns one stream. A superseded asynchronous lookup cannot start a new one.
@interface KitePreview : NSObject <SCStreamOutput, SCStreamDelegate>
@property SCStream *stream;
@property NSString *document;
@property NSString *title;
@property pid_t expectedPID;
@property CGRect frame;
@property pid_t pid;
@property CGWindowID windowID;
@property NSData *latest;
@property CIContext *context;
@end
static KitePreview *active;

static id attribute(AXUIElementRef el, CFStringRef key) {
  CFTypeRef value = NULL;
  if (AXUIElementCopyAttributeValue(el, key, &value)) return nil;
  return CFBridgingRelease(value);
}

@implementation KitePreview
- (BOOL)matchesDocument {
  if (!_document.length) return YES;
  AXUIElementRef app = AXUIElementCreateApplication(_pid);
  AXUIElementSetMessagingTimeout(app, 0.15);
  NSArray *windows = attribute(app, kAXWindowsAttribute);
  CFRelease(app);
  int matches = 0;
  for (id item in windows) {
    AXUIElementRef window = (__bridge AXUIElementRef)item;
    if (![attribute(window, kAXTitleAttribute) isEqual:_title]) continue;
    if (![attribute(window, kAXDocumentAttribute) isEqual:[NSURL fileURLWithPath:_document].absoluteString]) return NO;
    matches++;
  }
  return matches == 1;
}
// Opening a new document can precede both the window and its AXDocument URL.
// Repeat only discovery, never the action or a stopped capture.
- (void)waitForDocument:(NSString *)bundle {
  if (!_document.length) return;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
    if (active == self) [self start:bundle];
  });
}
- (void)start:(NSString *)bundle {
  [SCShareableContent getShareableContentExcludingDesktopWindows:YES onScreenWindowsOnly:YES
    completionHandler:^(SCShareableContent *content, NSError *error) {
      SCWindow *target = nil;
      for (SCWindow *w in content.windows) {
        if (w.windowLayer || (self.windowID && w.windowID != self.windowID)) continue;
        pid_t pid = w.owningApplication.processID;
        if (pid <= 0 || (self.expectedPID && pid != self.expectedPID) || ![[NSRunningApplication runningApplicationWithProcessIdentifier:pid].bundleURL.path isEqual:bundle]) continue;
        if (self.document.length && ![w.title isEqual:self.document.lastPathComponent]) continue;
        if (target) return;
        target = w;
      }
      if (!target) {
        if (!error) [self waitForDocument:bundle];
        return;
      }
      self.frame=target.frame;
      self.pid = target.owningApplication.processID;
      self.title = target.title;
      self.windowID = target.windowID;
      if (![self matchesDocument]) {
        [self waitForDocument:bundle];
        return;
      }
      dispatch_async(dispatch_get_main_queue(), ^{
        if (active != self) return;
        SCContentFilter *filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:target];
        SCStreamConfiguration *config = [SCStreamConfiguration new];
        CGSize size = target.frame.size;
        if (size.width < 1 || size.height < 1) return;
        CGFloat scale = MIN(2, 1600/MAX(size.width,size.height));
        config.width = ceil(size.width*scale);
        config.height = ceil(size.height*scale);
        config.minimumFrameInterval = CMTimeMake(1,8);
        config.showsCursor = NO;
        config.pixelFormat = kCVPixelFormatType_32BGRA;
        if (@available(macOS 14.0,*)) config.ignoreShadowsSingleWindow = YES;
        self.stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:self];
        dispatch_queue_t queue = dispatch_queue_create("kite.window.frames", DISPATCH_QUEUE_SERIAL);
        if (![self.stream addStreamOutput:self type:SCStreamOutputTypeScreen sampleHandlerQueue:queue error:nil]) {
          self.stream = nil;
          return;
        }
        [self.stream startCaptureWithCompletionHandler:^(NSError *failure) {
          if (failure) self.stream = nil;
        }];
      });
    }];
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  self.stream = nil;
  self.latest = nil;
}
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
  @autoreleasepool {
    if (stream != self.stream || !CMSampleBufferIsValid(sample)) return;
    NSArray *items = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, false);
    NSNumber *status = items.firstObject[SCStreamFrameInfoStatus];
    CVPixelBufferRef buffer = CMSampleBufferGetImageBuffer(sample);
    if (!buffer || !status || status.integerValue != SCFrameStatusComplete || ![self matchesDocument]) return;
    if (!_context) _context = [CIContext contextWithOptions:nil];
    CIImage *image = [CIImage imageWithCVPixelBuffer:buffer];
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    NSData *bytes = [_context JPEGRepresentationOfImage:image colorSpace:rgb options:@{}];
    CGColorSpaceRelease(rgb);
    if (bytes.length && bytes.length <= 4000000) self.latest = bytes;
  }
}
@end

napi_value computerPreview(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value args[5], result;
    size_t count = 5;
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok) return NULL;
    napi_get_undefined(env, &result);
    if (!count) {
      NSData *image = active.latest;
      if (image) {
        active.latest = nil;
        napi_create_buffer_copy(env, image.length, image.bytes, NULL, &result);
      }
      return result;
    }
    if (count==2 || count==5) {
      if (!active.expectedPID || !active.stream) return result;
      CGRect frame=active.frame;
      if(count==2){
        char geometry[160];
        snprintf(geometry,sizeof(geometry),"%.3f,%.3f,%.3f,%.3f",frame.origin.x,frame.origin.y,frame.size.width,frame.size.height);
        napi_create_string_utf8(env,geometry,NAPI_AUTO_LENGTH,&result);
        return result;
      }
      char operation[32];
      size_t length = 0;
      if (napi_get_value_string_utf8(env,args[0],operation,sizeof(operation),&length)!=napi_ok ||
          !length || length>=sizeof(operation)-1 || strlen(operation)!=length) return result;
      double coords[4];
      for(int i=0;i<4;i++)if(napi_get_value_double(env,args[i+1],&coords[i])!=napi_ok || !isfinite(coords[i]))return result;
      extern int KitePointer(pid_t,CGWindowID,CGRect,double *,NSString *);
      int status=KitePointer(active.pid,active.windowID,frame,coords,[NSString stringWithUTF8String:operation]);
      napi_create_int32(env,status,&result);
      return result;
    }
    SCStream *stream = active.stream;
    active.stream = nil;
    active = nil;
    [stream stopCaptureWithCompletionHandler:nil];
    if (count == 3 || count == 4) {
      char bundle[2048], file[4096];
      size_t length;
      uint32_t window;
      if (napi_get_value_uint32(env,args[0],&window) != napi_ok ||
          napi_get_value_string_utf8(env,args[1],bundle,sizeof(bundle),&length) != napi_ok || length >= sizeof(bundle)-1 ||
          napi_get_value_string_utf8(env,args[2],file,sizeof(file),&length) != napi_ok || length >= sizeof(file)-1) return result;
      int32_t expected=0;
      if(count==4 && (napi_get_value_int32(env,args[3],&expected)!=napi_ok || expected<=0))return result;
      active = [KitePreview new];
      active.expectedPID=expected;
      active.windowID = window;
      active.document = @(file);
      [active start:@(bundle)];
    }
    return result;
  }
}
