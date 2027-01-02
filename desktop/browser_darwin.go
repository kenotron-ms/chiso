//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework WebKit -framework QuartzCore -framework CoreGraphics
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
#include <stdlib.h>
#include <stdint.h>
#include <math.h>

extern void chisoBrowserResult(uint64_t requestID, const char* value, const char* error);

static WKContentWorld* browserAutomationWorld(void) {
    // WebKit can recreate a named world after its last reference is released.
    // Keep the world alive so virtual DOM targets survive across actions.
    static WKContentWorld* world;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        world = [[WKContentWorld worldWithName:@"Chiso Browser Automation"] retain];
    });
    return world;
}

static void browserEvaluate(void* pointer, const char* script, uint64_t requestID) {
    WKWebView* browser = (WKWebView*)pointer;
    NSString* expression = [NSString stringWithUTF8String:script];
    [browser evaluateJavaScript:expression inFrame:nil inContentWorld:browserAutomationWorld() completionHandler:^(id value, NSError* error) {
        NSString* result = [value isKindOfClass:[NSString class]] ? value : @"";
        chisoBrowserResult(requestID, result.UTF8String, error ? error.localizedDescription.UTF8String : NULL);
    }];
}

static NSString* browserJSErrorMessage(NSError* error) {
    if (error == nil) return @"";
    NSString* exception = error.userInfo[@"WKJavaScriptExceptionMessage"];
    if ([exception isKindOfClass:[NSString class]] && exception.length > 0) {
        return exception;
    }
    return error.localizedDescription ?: @"JavaScript evaluation failed";
}

static void browserCallAsyncPage(void* pointer, const char* script, uint64_t requestID) {
    WKWebView* browser = (WKWebView*)pointer;
    NSString* body = [NSString stringWithUTF8String:script];
    if (body == nil) {
        chisoBrowserResult(requestID, NULL, "webview_error:invalid UTF-8 script");
        return;
    }
    [browser callAsyncJavaScript:body
                       arguments:nil
                         inFrame:nil
                  inContentWorld:[WKContentWorld pageWorld]
               completionHandler:^(id value, NSError* error) {
        if (error != nil) {
            NSString* detail = browserJSErrorMessage(error);
            NSString* code = @"webview_error";
            if ([error.domain isEqualToString:WKErrorDomain]) {
                if (error.code == WKErrorJavaScriptExceptionOccurred) {
                    code = @"js_exception";
                } else if (error.code == WKErrorJavaScriptResultTypeIsUnsupported) {
                    code = @"non_json_result";
                }
            }
            NSString* payload = [NSString stringWithFormat:@"%@:%@", code, detail];
            chisoBrowserResult(requestID, NULL, payload.UTF8String);
            return;
        }
        NSString* result = [value isKindOfClass:[NSString class]] ? value : @"";
        chisoBrowserResult(requestID, result.UTF8String, NULL);
    }];
}

static void browserSnapshot(void* pointer, uint64_t requestID, double* width, double* height) {
    WKWebView* browser = (WKWebView*)pointer;
    *width = NSWidth(browser.bounds); *height = NSHeight(browser.bounds);
    [browser takeSnapshotWithConfiguration:nil completionHandler:^(NSImage* image, NSError* error) {
        if (error || image == nil) {
            chisoBrowserResult(requestID, NULL, error ? error.localizedDescription.UTF8String : "Snapshot unavailable");
            return;
        }
        CGImageRef pixels = [image CGImageForProposedRect:NULL context:nil hints:nil];
        if (pixels == NULL) {
            chisoBrowserResult(requestID, NULL, "Snapshot unavailable");
            return;
        }
        NSBitmapImageRep* bitmap = [[NSBitmapImageRep alloc] initWithCGImage:pixels];
        NSData* jpeg = [bitmap representationUsingType:NSBitmapImageFileTypeJPEG properties:@{NSImageCompressionFactor: @0.6}];
        [bitmap release];
        NSString* encoded = [jpeg base64EncodedStringWithOptions:0];
        chisoBrowserResult(requestID, encoded.UTF8String, NULL);
    }];
}


// App surfaces remain in the main WebView. The utility view yields rounded
// paint/input regions, with a transparent native layer continuing their shadows.
@interface ChisoBrowserShadowView : NSView
@end
@implementation ChisoBrowserShadowView
- (NSView*)hitTest:(NSPoint)point { return nil; }
- (BOOL)isOpaque { return NO; }
@end
// The container fits the source in the local pane while WebKit lays out the
// document at its controller's viewport. Empty regions yield to the app.
@interface ChisoBrowserContainer : NSView
@end
@implementation ChisoBrowserContainer
- (NSView*)hitTest:(NSPoint)point {
    NSView* hit = [super hitTest:point];
    return hit == self ? nil : hit;
}
@end
// Reserve an off-display screen coordinate for the release of an interrupted
// viewer gesture. Screen coordinates are shared by the view and its subframes.
static const NSInteger viewerCancelScreenX = -1048576;

@interface ChisoUtilityBrowser : WKWebView {
@public
    BOOL captureOnly;
    BOOL viewerControlled;
    BOOL viewerButtonDown;
    BOOL viewerComposing;
    uint64_t viewerGeneration;
    NSInteger viewerEventNumber;
    NSArray* appRegions;
    NSString* appLayerKey;
    ChisoBrowserShadowView* appShadows;
}
@end
@implementation ChisoUtilityBrowser
- (BOOL)acceptsFirstResponder { return !captureOnly && !viewerControlled && [super acceptsFirstResponder]; }
- (BOOL)canBecomeKeyView { return !captureOnly && !viewerControlled && [super canBecomeKeyView]; }
- (BOOL)isAccessibilityElement { return !captureOnly && !viewerControlled && [super isAccessibilityElement]; }
- (NSArray*)accessibilityChildren { return (captureOnly || viewerControlled) ? @[] : [super accessibilityChildren]; }
- (NSView*)hitTest:(NSPoint)point {
    if (captureOnly) return nil;
    NSPoint local = [self.superview convertPoint:point toView:self.superview.superview];
    local.x -= NSMinX(self.superview.frame);
    local.y -= NSMinY(self.superview.frame);
    for (NSDictionary* region in appRegions) {
        NSRect rect = NSRectFromString(region[@"rect"]);
        CGFloat radius = [region[@"radius"] doubleValue];
        if ([[NSBezierPath bezierPathWithRoundedRect:rect xRadius:radius yRadius:radius] containsPoint:local]) return nil;
    }
    NSView* hit = [super hitTest:point];
    // Keep AppKit's local events off the WebKit responder chain while a
    // viewer owns the tab. Toolbar exclusions and points outside still pass.
    return viewerControlled && hit ? appShadows : hit;
}
- (void)sendViewerMouse:(NSEventType)type at:(NSPoint)location {
    BOOL pressed = type == NSEventTypeLeftMouseDown || type == NSEventTypeLeftMouseDragged;
    NSEvent* event = [NSEvent mouseEventWithType:type location:location modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:self.window.windowNumber context:nil
        eventNumber:++viewerEventNumber clickCount:(type == NSEventTypeMouseMoved ? 0 : 1) pressure:(pressed ? 1 : 0)];
    switch (type) {
        case NSEventTypeLeftMouseDown: [super mouseDown:event]; break;
        case NSEventTypeMouseMoved:
        case NSEventTypeLeftMouseDragged:
            // WKWebView receives ordinary hover via a tracking-area owner, which
            // only watches the topmost local view. Its motion responder forwards
            // the original event type, including an unpressed move, to this page.
            [super mouseDragged:event];
            break;
        case NSEventTypeLeftMouseUp: [super mouseUp:event]; break;
        default: break;
    }
}
- (void)cancelViewerComposition {
    if (!viewerComposing) return;
    viewerComposing = NO;
    id<NSTextInputClient> client = (id<NSTextInputClient>)self;
    [client setMarkedText:@"" selectedRange:NSMakeRange(0, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
}
- (void)cancelViewerPointer {
    if (!viewerButtonDown) return;
    viewerButtonDown = NO;
    NSPoint outside = [self.window convertPointFromScreen:NSMakePoint(viewerCancelScreenX, -1)];
    [self sendViewerMouse:NSEventTypeLeftMouseUp at:outside];
}
- (BOOL)viewerInput:(NSString*)action x:(double)x y:(double)y dx:(double)dx dy:(double)dy {
    if ([action isEqualToString:@"cancel"]) {
        [self cancelViewerPointer];
        return YES;
    }
    if (!viewerControlled || !self.window || NSIsEmptyRect(self.bounds)) return NO;
    CGFloat width = NSWidth(self.bounds), height = NSHeight(self.bounds);
    NSPoint point = NSMakePoint(x * width, (self.isFlipped ? y : 1-y) * height);
    NSPoint location = [self convertPoint:point toView:nil];
    BOOL click = [action isEqualToString:@"click"];
    if (click || [action isEqualToString:@"down"]) {
        if (viewerButtonDown) return YES;
        viewerButtonDown = YES;
        [self sendViewerMouse:NSEventTypeLeftMouseDown at:location];
        if (!click) return YES;
    }
    if (click || [action isEqualToString:@"up"]) {
        if (viewerButtonDown) {
            viewerButtonDown = NO;
            [self sendViewerMouse:NSEventTypeLeftMouseUp at:location];
        }
    } else if ([action isEqualToString:@"move"]) {
        [self sendViewerMouse:(viewerButtonDown ? NSEventTypeLeftMouseDragged : NSEventTypeMouseMoved) at:location];
    } else if ([action isEqualToString:@"wheel"]) {
        // A windowless CGEvent becomes an NSEvent in flipped screen coordinates.
        // Encode the desired window-relative point for WebKit's locationInWindow.
        CGEventRef wheel = CGEventCreateScrollWheelEvent2(NULL, kCGScrollEventUnitPixel, 2,
            lround(fmax(-32767, fmin(32767, -dy * height))),
            lround(fmax(-32767, fmin(32767, -dx * width))), 0);
        if (!wheel) return NO;
        CGEventSetLocation(wheel, CGPointMake(location.x, NSMaxY(NSScreen.screens.firstObject.frame) - location.y));
        CGEventSetIntegerValueField(wheel, kCGScrollWheelEventIsContinuous, 1);
        [super scrollWheel:[NSEvent eventWithCGEvent:wheel]];
        CFRelease(wheel);
    }
    return YES;
}
- (void)dealloc {
    [appRegions release]; [appLayerKey release];
    [appShadows removeFromSuperview]; [appShadows release];
    [super dealloc];
}
@end

static CALayer* browserAlphaMask(CGImageRef image, NSRect bounds) {
    CALayer* mask = [CALayer layer];
    mask.frame = bounds; mask.contents = (id)image;
    return mask;
}
static void browserAppLayers(void* pointer, const char* json, double x, double y) {
    ChisoUtilityBrowser* browser = (ChisoUtilityBrowser*)pointer;
    CGFloat scale = browser.window.backingScaleFactor ?: 1;
    NSView* container = browser.superview;
    NSRect bounds = (NSRect){NSZeroPoint,container.frame.size};
    NSString* raw = [NSString stringWithUTF8String:json];
    NSString* key = [NSString stringWithFormat:@"%@|%@|%@|%g|%g|%g",raw,NSStringFromRect(bounds),NSStringFromRect(container.bounds),x,y,scale];
    browser->appShadows.frame = container.frame;
    if ([browser->appLayerKey isEqualToString:key]) return;
    [browser->appLayerKey release]; browser->appLayerKey = [key copy];
    NSArray* regions = [NSJSONSerialization JSONObjectWithData:[raw dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    if (![regions isKindOfClass:[NSArray class]]) regions = @[];
    NSMutableArray* localRegions = [NSMutableArray array];
    container.wantsLayer = YES;
    browser->appShadows.wantsLayer = YES;
    browser->appShadows.layer.sublayers = nil;
    // Cap raster memory even for unusually large/high-density windows.
    scale = MIN(scale, 2);
    if (bounds.size.width * bounds.size.height * scale * scale > 16000000) scale = sqrt(16000000 / (bounds.size.width * bounds.size.height));
    size_t width = MAX(1,ceil(bounds.size.width*scale)), height = MAX(1,ceil(bounds.size.height*scale));
    CGContextRef mask = CGBitmapContextCreate(NULL,width,height,8,width,NULL,(CGBitmapInfo)kCGImageAlphaOnly);
    if (mask == NULL) return;
    CGContextScaleCTM(mask,scale,scale);
    CGContextSetGrayFillColor(mask,1,1); CGContextFillRect(mask,NSRectToCGRect(bounds));
    CGContextSetBlendMode(mask,kCGBlendModeClear);
    for (NSDictionary* region in regions) {
        NSRect rect = NSMakeRect([region[@"X"] doubleValue]-x,
            bounds.size.height-([region[@"Y"] doubleValue]-y)-[region[@"Height"] doubleValue],
            [region[@"Width"] doubleValue],[region[@"Height"] doubleValue]);
        CGFloat radius = [region[@"Radius"] doubleValue];
        if (![region[@"PaintOnly"] boolValue]) [localRegions addObject:@{@"rect":NSStringFromRect(rect),@"radius":@(radius)}];
        // Outline ink can extend past the surface without owning native input.
        CGFloat paintOutset = [region[@"PaintOutset"] doubleValue];
        CGRect paintRect = CGRectInset(NSRectToCGRect(rect),-paintOutset,-paintOutset);
        CGPathRef path;
        if ([region[@"PaintDiamond"] boolValue]) {
            CGMutablePathRef diamond = CGPathCreateMutable();
            CGPathMoveToPoint(diamond,NULL,CGRectGetMidX(paintRect),CGRectGetMinY(paintRect));
            CGPathAddLineToPoint(diamond,NULL,CGRectGetMaxX(paintRect),CGRectGetMidY(paintRect));
            CGPathAddLineToPoint(diamond,NULL,CGRectGetMidX(paintRect),CGRectGetMaxY(paintRect));
            CGPathAddLineToPoint(diamond,NULL,CGRectGetMinX(paintRect),CGRectGetMidY(paintRect));
            CGPathCloseSubpath(diamond); path = diamond;
        } else path = CGPathCreateWithRoundedRect(paintRect,radius+paintOutset,radius+paintOutset,NULL);
        CGContextAddPath(mask,path); CGContextFillPath(mask); CGPathRelease(path);
        for (NSDictionary* shadow in region[@"Shadows"]) {
            CGFloat spread = [shadow[@"Spread"] doubleValue];
            CGRect shadowRect = CGRectInset(NSRectToCGRect(rect),-spread,-spread);
            if (shadowRect.size.width<=0 || shadowRect.size.height<=0) continue;
            CALayer* layer = [CALayer layer]; layer.frame = bounds;
            CGColorRef color = CGColorCreateGenericRGB([shadow[@"R"] doubleValue],[shadow[@"G"] doubleValue],[shadow[@"B"] doubleValue],1);
            layer.shadowColor = color; CGColorRelease(color);
            layer.shadowOpacity = [shadow[@"A"] floatValue];
            layer.shadowRadius = [shadow[@"Blur"] doubleValue]/2;
            layer.shadowOffset = CGSizeMake([shadow[@"X"] doubleValue],-[shadow[@"Y"] doubleValue]);
            CGPathRef shadowPath = CGPathCreateWithRoundedRect(shadowRect,MAX(0,radius+spread),MAX(0,radius+spread),NULL);
            layer.shadowPath = shadowPath; CGPathRelease(shadowPath);
            [browser->appShadows.layer addSublayer:layer];
        }
    }
    [browser->appRegions release]; browser->appRegions = [localRegions copy];
    CGImageRef image = CGBitmapContextCreateImage(mask); CGContextRelease(mask);
    [CATransaction begin]; [CATransaction setDisableActions:YES];
    container.layer.mask = browserAlphaMask(image,container.bounds);
    browser->appShadows.layer.mask = browserAlphaMask(image,bounds);
    [CATransaction commit]; CGImageRelease(image);
}

// WebKit explicitly asks its window for first responder when an editable
// element is clicked. AppKit can resign the local editor before consulting
// the proposed responder. Reject that request at this window's boundary.
// WebviewWindow is the window class supplied by the pinned Wails adapter.
// It inherits makeFirstResponder: from NSWindow.
@interface WebviewWindow : NSWindow
@end
@implementation WebviewWindow (ChisoBrowserFocus)
- (BOOL)makeFirstResponder:(NSResponder*)proposed {
    if ([proposed isKindOfClass:[NSView class]]) {
        for (NSView* view = (NSView*)proposed; view; view = view.superview) {
            if ([view isKindOfClass:[ChisoUtilityBrowser class]]) {
                ChisoUtilityBrowser* browser = (ChisoUtilityBrowser*)view;
                if (browser->viewerControlled || browser->captureOnly) return NO;
                break;
            }
        }
    }
    return [super makeFirstResponder:proposed];
}
@end

static void* browserCreate(void* windowPtr, const char* address) {
    NSWindow* window = (NSWindow*)windowPtr;
    if (window == nil || window.contentView == nil) return NULL;
    WKWebViewConfiguration* configuration = [[WKWebViewConfiguration alloc] init];
    // WebKit can turn an outside mouse-up into a click on a common ancestor.
    // Let the up finish the gesture, then consume only its marked click before
    // page listeners and default activation. Ordinary releases use real points.
    NSString* guardSource = [NSString stringWithFormat:
        @"window.addEventListener('click', event => {"
         "  if (event.isTrusted && event.screenX === %ld) {"
         "    event.preventDefault(); event.stopImmediatePropagation();"
         "  }"
         "}, true);", (long)viewerCancelScreenX];
    WKUserScript* guard = [[WKUserScript alloc] initWithSource:guardSource
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:NO
        inContentWorld:browserAutomationWorld()];
    [configuration.userContentController addUserScript:guard];
    [guard release];
    configuration.websiteDataStore = [WKWebsiteDataStore defaultDataStore];
    ChisoUtilityBrowser* browser = [[ChisoUtilityBrowser alloc] initWithFrame:window.contentView.bounds configuration:configuration];
    [configuration release];
    browser.hidden = YES;
    browser.allowsBackForwardNavigationGestures = YES;
    ChisoBrowserContainer* container = [[ChisoBrowserContainer alloc] initWithFrame:browser.frame];
    [container addSubview:browser];
    [window.contentView addSubview:container];
    [container release];
    browser->appShadows = [[ChisoBrowserShadowView alloc] initWithFrame:browser.frame];
    browser->appShadows.hidden = YES;
    [window.contentView addSubview:browser->appShadows positioned:NSWindowAbove relativeTo:container];
    NSString* raw = [NSString stringWithUTF8String:address];
    NSURL* url = [NSURL URLWithString:raw];
    if (url != nil && raw.length > 0) [browser loadRequest:[NSURLRequest requestWithURL:url]];
    return browser;
}

static void browserRemove(void* pointer) {
    WKWebView* browser = (WKWebView*)pointer;
    [browser stopLoading];
    [browser.superview removeFromSuperview];
    [browser release];
}

static bool browserViewerInput(void* pointer, const char* action, double x, double y, double dx, double dy) {
    return [(ChisoUtilityBrowser*)pointer viewerInput:[NSString stringWithUTF8String:action] x:x y:y dx:dx dy:dy];
}

// Deliver editing to the target view directly. Sending a key through the
// application or its input context could edit the local first responder.
static void browserViewerEdit(void* pointer, const char* actionName, const char* keyName,
                              const char* bytes, size_t length, int modifiers) {
    ChisoUtilityBrowser* view = (ChisoUtilityBrowser*)pointer;
    if (!view->viewerControlled) return;
    NSString* action = [NSString stringWithUTF8String:actionName];
    NSString* text = [[[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding] autorelease];
    id<NSTextInputClient> client = (id<NSTextInputClient>)view;
    NSRange selection = NSMakeRange(NSNotFound, 0);
    if ([action isEqualToString:@"blur"] || ([action isEqualToString:@"commit"] && !text.length)) {
        [view cancelViewerComposition];
    } else if ([action isEqualToString:@"preedit"]) {
        if (text.length) {
            [client setMarkedText:text selectedRange:NSMakeRange(text.length, 0) replacementRange:selection];
            view->viewerComposing = YES;
        } else {
            [view cancelViewerComposition];
        }
    } else if ([action isEqualToString:@"text"] || [action isEqualToString:@"commit"]) {
        [client insertText:text replacementRange:selection];
        view->viewerComposing = NO;
    } else {
        NSString* key = [NSString stringWithUTF8String:keyName];
        BOOL shift = (modifiers & 8) != 0, meta = (modifiers & 4) != 0, word = (modifiers & 3) != 0;
        if ([key isEqualToString:@"Enter"]) { [view insertNewline:nil]; return; }
        if (text.length) { [client insertText:text replacementRange:selection]; return; }
        if (meta && [key.lowercaseString isEqualToString:@"a"]) { [view selectAll:nil]; return; }
        if ([key isEqualToString:@"Backspace"]) {
            if (meta) [view deleteToBeginningOfLine:nil]; else if (word) [view deleteWordBackward:nil]; else [view deleteBackward:nil];
            return;
        }
        if ([key isEqualToString:@"Delete"]) {
            if (word) [view deleteWordForward:nil]; else [view deleteForward:nil];
            return;
        }
        // Only these editing commands may be sent to the view.
        NSString* movement = @{
            @"ArrowLeft":meta ? @"moveToBeginningOfLine" : word ? @"moveWordLeft" : @"moveLeft",
            @"ArrowRight":meta ? @"moveToEndOfLine" : word ? @"moveWordRight" : @"moveRight",
            @"ArrowUp":meta ? @"moveToBeginningOfDocument" : @"moveUp",
            @"ArrowDown":meta ? @"moveToEndOfDocument" : @"moveDown",
            @"Home":@"moveToBeginningOfLine", @"End":@"moveToEndOfLine"
        }[key];
        if (movement) {
            SEL selector = NSSelectorFromString([movement stringByAppendingString:shift ? @"AndModifySelection:" : @":"]);
            [view performSelector:selector withObject:nil];
        }
    }
}

static void browserShow(void* pointer, bool show, bool capturing, bool controlled, uint64_t generation) {
    ChisoUtilityBrowser* browser = (ChisoUtilityBrowser*)pointer;
    if (browser->viewerGeneration != generation) {
        [browser cancelViewerPointer];
        [browser cancelViewerComposition];
        browser->viewerGeneration = generation;
    }
    if (controlled && !browser->viewerControlled) {
        NSResponder* responder = browser.window.firstResponder;
        if ([responder isKindOfClass:[NSView class]] && [(NSView*)responder isDescendantOf:browser])
            [browser.window makeFirstResponder:nil];
    }
    browser->viewerControlled = controlled;
    if (!show && !browser.hidden && !browser->captureOnly) {
        // Yield the key view when a locally visible tab leaves the pane.
        browser.hidden = YES;
        [browser evaluateJavaScript:@"window[Symbol.for('chiso.browserAutomation')]?.clearCue?.()"
                         inFrame:nil inContentWorld:browserAutomationWorld() completionHandler:nil];
    }
    // WebKit suspends animation in hidden views. Keep the same document in
    // its window during a capture, with no local pixels or input surface.
    browser->captureOnly = !show && capturing;
    browser.alphaValue = browser->captureOnly ? 0 : 1;
    browser.hidden = !show && !capturing;
    browser->appShadows.hidden = !show;
}

static void browserFrame(void* pointer, void* windowPtr, double x, double y, double width, double height, double sourceWidth, double sourceHeight) {
    WKWebView* view = (WKWebView*)pointer;
    NSView* container = view.superview;
    NSWindow* window = (NSWindow*)windowPtr;
    NSView* content = window.contentView;
    double bottom = content.bounds.size.height - y - height;
    container.frame = NSMakeRect(x, bottom, width, height);
    container.bounds = NSMakeRect(0, 0, sourceWidth, sourceHeight);
    view.frame = container.bounds;
}

static void browserNavigate(void* pointer, const char* address) {
    WKWebView* browser = (WKWebView*)pointer;
    NSURL* url = [NSURL URLWithString:[NSString stringWithUTF8String:address]];
    if (url != nil) [browser loadRequest:[NSURLRequest requestWithURL:url]];
}

static void browserGoBack(void* pointer) { [(WKWebView*)pointer goBack]; }
static void browserGoForward(void* pointer) { [(WKWebView*)pointer goForward]; }
static void browserReload(void* pointer) { [(WKWebView*)pointer reload]; }
static bool browserCanGoBack(void* pointer) { return [(WKWebView*)pointer canGoBack]; }
static bool browserCanGoForward(void* pointer) { return [(WKWebView*)pointer canGoForward]; }
static const char* browserURL(void* pointer) {
    NSString* value = [[((WKWebView*)pointer).URL absoluteString] copy];
    if (value == nil) return strdup("");
    const char* result = strdup(value.UTF8String);
    [value release];
    return result;
}
static const char* browserTitle(void* pointer) {
    NSString* value = [((WKWebView*)pointer).title copy];
    if (value == nil) return strdup("");
    const char* result = strdup(value.UTF8String);
    [value release];
    return result;
}
*/
import "C"

import (
	"encoding/json"
	"errors"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/kenotron-ms/chiso/internal/browserautomation"
)

func (c *Companion) browserEvaluate(id, script string) (string, error) {
	c.mu.Lock()
	tab := c.browserTabs[id]
	c.mu.Unlock()
	if tab == nil {
		return "", errors.New("browser tab not found")
	}
	requestID, response := browserResultSubscribe()
	application.InvokeSync(func() {
		value := C.CString(script)
		C.browserEvaluate(tab.view, value, C.uint64_t(requestID))
		C.free(unsafe.Pointer(value))
	})
	select {
	case result := <-response:
		return result.value, result.err
	case <-time.After(15 * time.Second):
		browserResultCancel(requestID)
		return "", errors.New("browser action timed out")
	}
}

func (c *Companion) browserEvaluatePage(id, script string) (string, error) {
	c.mu.Lock()
	tab := c.browserTabs[id]
	c.mu.Unlock()
	if tab == nil {
		return "", errors.New("browser tab not found")
	}
	requestID, response := browserResultSubscribe()
	application.InvokeSync(func() {
		value := C.CString(script)
		C.browserCallAsyncPage(tab.view, value, C.uint64_t(requestID))
		C.free(unsafe.Pointer(value))
	})
	select {
	case result := <-response:
		return result.value, result.err
	case <-time.After(15 * time.Second):
		browserResultCancel(requestID)
		return "", browserautomation.ErrTimeout
	}
}

func (c *Companion) browserScreenshot(id string) (string, float64, float64, error) {
	c.mu.Lock()
	tab := c.browserTabs[id]
	c.mu.Unlock()
	if tab == nil {
		return "", 0, 0, errors.New("browser tab not found")
	}
	requestID, response := browserResultSubscribe()
	var width, height C.double
	application.InvokeSync(func() { C.browserSnapshot(tab.view, C.uint64_t(requestID), &width, &height) })
	select {
	case result := <-response:
		return result.value, float64(width), float64(height), result.err
	case <-time.After(15 * time.Second):
		browserResultCancel(requestID)
		return "", 0, 0, errors.New("browser screenshot timed out")
	}
}

func (tab *browserTab) viewerEdit(action, key, text string, modifiers int) {
	name, keyName, value := C.CString(action), C.CString(key), C.CString(text)
	defer C.free(unsafe.Pointer(name))
	defer C.free(unsafe.Pointer(keyName))
	defer C.free(unsafe.Pointer(value))
	application.InvokeSync(func() {
		C.browserViewerEdit(tab.view, name, keyName, value, C.size_t(len(text)), C.int(modifiers))
	})
}

func (tab *browserTab) viewerInput(action string, x, y, dx, dy float64) bool {
	var sent bool
	name := C.CString(action)
	defer C.free(unsafe.Pointer(name))
	application.InvokeSync(func() {
		sent = bool(C.browserViewerInput(tab.view, name, C.double(x), C.double(y), C.double(dx), C.double(dy)))
	})
	return sent
}

type browserTab struct {
	control  browserViewerControl
	captures int
	id       string
	view     unsafe.Pointer
	started  bool
}

type browserRect struct{ X, Y, Width, Height float64 }

func (c *Companion) browserOpen(id, address string, selectTab bool) error {
	window, ok := c.app.Window.GetByName("chiso")
	if !ok {
		return errors.New("Chiso window is not open")
	}
	c.mu.Lock()
	if c.browserTabs[id] != nil {
		if selectTab {
			c.activeBrowser = id
		}
		c.mu.Unlock()
		c.browserLayout()
		return nil
	}
	c.mu.Unlock()
	var pointer unsafe.Pointer
	application.InvokeSync(func() {
		if native := window.NativeWindow(); native != nil {
			value := C.CString(address)
			pointer = C.browserCreate(native, value)
			C.free(unsafe.Pointer(value))
		}
	})
	if pointer == nil {
		return errors.New("could not create native browser view")
	}
	c.mu.Lock()
	if c.browserTabs == nil {
		c.browserTabs = make(map[string]*browserTab)
	}
	c.browserTabs[id] = &browserTab{id: id, view: pointer, started: address != ""}
	if selectTab {
		c.activeBrowser = id
	}
	c.mu.Unlock()
	c.browserLayout()
	return nil
}

// Callers hold bridgeMu so views remain valid while Cocoa operations run through InvokeSync.
func (c *Companion) browserLayout() {
	window, ok := c.app.Window.GetByName("chiso")
	if !ok {
		return
	}
	c.mu.Lock()
	rect, visible := c.browserRect, c.browserVisible
	exclusions, _ := json.Marshal(c.browserExclusions)
	active := c.activeBrowser
	tabs := make([]browserTab, 0, len(c.browserTabs))
	for _, tab := range c.browserTabs {
		tabs = append(tabs, *tab)
	}
	c.mu.Unlock()
	application.InvokeSync(func() {
		geometry := C.CString(string(exclusions))
		defer C.free(unsafe.Pointer(geometry))
		for _, tab := range tabs {
			show := visible && tab.started && tab.id == active && rect.Width > 0 && rect.Height > 0
			C.browserShow(tab.view, C.bool(show), C.bool(tab.captures > 0), C.bool(tab.control.Controller != 0), C.uint64_t(tab.control.Generation))
			frame := rect
			w, h := rect.Width, rect.Height
			if tab.control.width > 0 {
				w, h = float64(tab.control.width), float64(tab.control.height)
				frame.Width, frame.Height = w, h
				if show {
					scale := min(rect.Width/w, rect.Height/h)
					frame.Width, frame.Height = w*scale, h*scale
					frame.X += (rect.Width - frame.Width) / 2
					frame.Y += (rect.Height - frame.Height) / 2
				}
			}
			if w > 0 && h > 0 {
				C.browserFrame(tab.view, window.NativeWindow(), C.double(frame.X), C.double(frame.Y), C.double(frame.Width), C.double(frame.Height), C.double(w), C.double(h))
				if show {
					C.browserAppLayers(tab.view, geometry, C.double(frame.X), C.double(frame.Y))
				}
			}
		}
	})
}

func (c *Companion) browserSelect(id string) error {
	c.mu.Lock()
	if c.browserTabs[id] == nil {
		c.mu.Unlock()
		return errors.New("browser tab not found")
	}
	c.activeBrowser = id
	c.mu.Unlock()
	c.browserLayout()
	return nil
}

func (c *Companion) browserClose(id string) {
	c.mu.Lock()
	tab := c.browserTabs[id]
	delete(c.browserTabs, id)
	delete(c.browserRefs, id)
	if c.activeBrowser == id {
		c.activeBrowser = ""
		for next := range c.browserTabs {
			if c.activeBrowser == "" || next < c.activeBrowser {
				c.activeBrowser = next
			}
		}
	}
	c.mu.Unlock()
	if tab != nil {
		application.InvokeSync(func() { C.browserRemove(tab.view) })
	}
	c.browserLayout()
}

// Reset native views when the Chiso page changes: the old page can no longer
// send close messages once its origin stops matching activeChisoURL.
func (c *Companion) browserCloseAll() {
	c.mu.Lock()
	tabs := make([]browserTab, 0, len(c.browserTabs))
	for _, tab := range c.browserTabs {
		tabs = append(tabs, *tab)
	}
	c.browserTabs = make(map[string]*browserTab)
	c.browserRefs = nil
	c.activeBrowser = ""
	c.browserRect, c.browserVisible = browserRect{}, false
	c.browserExclusions = nil
	c.mu.Unlock()
	if len(tabs) > 0 {
		application.InvokeSync(func() {
			for _, tab := range tabs {
				C.browserRemove(tab.view)
			}
		})
	}
}

func (c *Companion) browserAction(id string, action string, address string) error {
	c.mu.Lock()
	tab := c.browserTabs[id]
	c.mu.Unlock()
	if tab == nil {
		return errors.New("browser tab not found")
	}
	if action == "navigate" {
		c.mu.Lock()
		tab.started = true
		c.mu.Unlock()
		defer c.browserLayout()
	}
	application.InvokeSync(func() {
		switch action {
		case "navigate":
			value := C.CString(address)
			C.browserNavigate(tab.view, value)
			C.free(unsafe.Pointer(value))
		case "back":
			C.browserGoBack(tab.view)
		case "forward":
			C.browserGoForward(tab.view)
		case "reload":
			C.browserReload(tab.view)
		}
	})
	return nil
}

type browserTabState struct {
	CanResize    bool                 `json:"canResize"`
	CanKeyboard  bool                 `json:"canKeyboard"`
	CanPointer   bool                 `json:"canPointer"`
	CanClick     bool                 `json:"canClick"`
	Control      browserViewerControl `json:"control"`
	ID           string               `json:"id"`
	URL          string               `json:"url"`
	Title        string               `json:"title"`
	CanGoBack    bool                 `json:"canGoBack"`
	CanGoForward bool                 `json:"canGoForward"`
}

func (c *Companion) browserState() (string, []browserTabState) {
	c.mu.Lock()
	active := c.activeBrowser
	tabs := make([]browserTab, 0, len(c.browserTabs))
	for _, tab := range c.browserTabs {
		tabs = append(tabs, *tab)
	}
	c.mu.Unlock()
	states := make([]browserTabState, 0, len(tabs))
	application.InvokeSync(func() {
		for _, tab := range tabs {
			urlValue, titleValue := C.browserURL(tab.view), C.browserTitle(tab.view)
			states = append(states, browserTabState{CanResize: true, CanClick: true, CanPointer: true, CanKeyboard: true, Control: tab.control, ID: tab.id, URL: C.GoString(urlValue), Title: C.GoString(titleValue), CanGoBack: bool(C.browserCanGoBack(tab.view)), CanGoForward: bool(C.browserCanGoForward(tab.view))})
			C.free(unsafe.Pointer(urlValue))
			C.free(unsafe.Pointer(titleValue))
		}
	})
	return active, states
}
