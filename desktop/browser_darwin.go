//go:build darwin

package main

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Cocoa -framework WebKit -framework QuartzCore -framework ApplicationServices
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/message.h>
#import <ApplicationServices/ApplicationServices.h>
#include <stdlib.h>
#include <stdint.h>
#include <math.h>

static void browserStreamInitialize(void*,void*,const char*);
static void browserStreamDestroy(void*);
static void browserStreamArrange(void*);
static NSView* browserPaintSurface(void*);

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

static void browserSnapshot(void* pointer, uint64_t requestID) {
    WKWebView* browser = (WKWebView*)pointer;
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
@class ChisoUtilityBrowser;
@interface ChisoBrowserPreview : NSImageView { @public ChisoUtilityBrowser* owner; }
@end
@interface ChisoUtilityBrowser : WKWebView {
@public
    NSArray* appRegions;
    NSString* appLayerKey;
    ChisoBrowserShadowView* appShadows;
    NSWindow *streamParent, *streamParking;
    NSImageView* streamPreview;
    id streamInputMonitor;
    char* streamID;
    BOOL streamVisible, streamForeign, streamViewed, streamAgent;
    NSRect streamLocalFrame;
    CGFloat streamScale;
}
@end
@implementation ChisoUtilityBrowser
- (NSView*)hitTest:(NSPoint)point {
    if(streamForeign)return [super hitTest:point];
    NSPoint local = [self convertPoint:point fromView:self.superview];
    if (self.isFlipped) local.y = self.bounds.size.height - local.y;
    for (NSDictionary* region in appRegions) {
        NSRect rect = NSRectFromString(region[@"rect"]);
        CGFloat radius = [region[@"radius"] doubleValue];
        if ([[NSBezierPath bezierPathWithRoundedRect:rect xRadius:radius yRadius:radius] containsPoint:local]) return nil;
    }
    return [super hitTest:point];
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
    NSView* surface = browserPaintSurface(browser);
    CGFloat scale = surface.window.backingScaleFactor ?: 1;
    NSRect bounds = surface.bounds;
    NSString* raw = [NSString stringWithUTF8String:json];
    NSString* key = [NSString stringWithFormat:@"%@|%@|%g|%g|%g",raw,NSStringFromRect(bounds),x,y,scale];
    browser->appShadows.frame = surface.frame;
    if ([browser->appLayerKey isEqualToString:key]) return;
    [browser->appLayerKey release]; browser->appLayerKey = [key copy];
    NSArray* regions = [NSJSONSerialization JSONObjectWithData:[raw dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    if (![regions isKindOfClass:[NSArray class]]) regions = @[];
    NSMutableArray* localRegions = [NSMutableArray array];
    surface.wantsLayer = YES;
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
    surface.layer.mask = browserAlphaMask(image,bounds);
    browser->appShadows.layer.mask = browserAlphaMask(image,bounds);
    [CATransaction commit]; CGImageRelease(image);
}

static void* browserCreate(void* windowPtr, const char* address, const char* id) {
    NSWindow* window = (NSWindow*)windowPtr;
    if (window == nil || window.contentView == nil) return NULL;
    WKWebViewConfiguration* configuration = [[WKWebViewConfiguration alloc] init];
    configuration.websiteDataStore = [WKWebsiteDataStore defaultDataStore];
    ChisoUtilityBrowser* browser = [[ChisoUtilityBrowser alloc] initWithFrame:window.contentView.bounds configuration:configuration];
    [configuration release];
    browser.hidden = YES;
    browser.allowsBackForwardNavigationGestures = YES;
    [window.contentView addSubview:browser];
    browser->appShadows = [[ChisoBrowserShadowView alloc] initWithFrame:browser.frame];
    browser->appShadows.hidden = YES;
    [window.contentView addSubview:browser->appShadows positioned:NSWindowAbove relativeTo:browser];
    browserStreamInitialize(browser,window,id);
    NSString* raw = [NSString stringWithUTF8String:address];
    NSURL* url = [NSURL URLWithString:raw];
    if (url != nil && raw.length > 0) [browser loadRequest:[NSURLRequest requestWithURL:url]];
    return browser;
}

static void browserRemove(void* pointer) {
    WKWebView* browser = (WKWebView*)pointer;
    [browser stopLoading];
    browserStreamDestroy(browser);
    [browser removeFromSuperview];
    [browser release];
}

static void browserShow(void* pointer, bool show) {
    WKWebView* browser = (WKWebView*)pointer;
    if (!show && !browser.hidden) {
        [browser evaluateJavaScript:@"window[Symbol.for('chiso.browserAutomation')]?.clearCue?.()"
                         inFrame:nil inContentWorld:browserAutomationWorld() completionHandler:nil];
    }
    ((ChisoUtilityBrowser*)browser)->streamVisible=show;
    browserStreamArrange(browser);
}

static void browserFrame(void* pointer, void* windowPtr, double x, double y, double width, double height) {
    NSWindow* window = (NSWindow*)windowPtr;
    NSView* content = window.contentView;
    double bottom = content.bounds.size.height - y - height;
    ChisoUtilityBrowser* browser=pointer;
    if(browser->streamParent!=window){[window retain];[browser->streamParent release];browser->streamParent=window;[browser->streamPreview removeFromSuperview];[window.contentView addSubview:browser->streamPreview];[browser->appShadows removeFromSuperview];[window.contentView addSubview:browser->appShadows];}
    browser->streamLocalFrame=NSMakeRect(x,bottom,width,height);
    browser->streamPreview.frame=browser->streamLocalFrame;
    browserStreamArrange(browser);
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
#include "browser_stream_native.h"
*/
import "C"

import (
	"encoding/json"
	"errors"
	"github.com/kenotron-ms/chiso/internal/browserhost"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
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
		return "", errBrowserEvalTimeout
	}
}

func (c *Companion) browserScreenshot(id string) (string, error) {
	c.mu.Lock()
	tab := c.browserTabs[id]
	c.mu.Unlock()
	if tab == nil {
		return "", errors.New("browser tab not found")
	}
	requestID, response := browserResultSubscribe()
	application.InvokeSync(func() { C.browserSnapshot(tab.view, C.uint64_t(requestID)) })
	select {
	case result := <-response:
		return result.value, result.err
	case <-time.After(15 * time.Second):
		browserResultCancel(requestID)
		return "", errors.New("browser screenshot timed out")
	}
}

type browserTab struct {
	id            string
	view          unsafe.Pointer
	started       bool
	streamForeign bool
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
			identity := C.CString(id)
			pointer = C.browserCreate(native, value, identity)
			C.free(unsafe.Pointer(identity))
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
	browserStreamOwners.Store(id, c)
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
	for _, tab := range tabs {
		if c.browserStreams != nil {
			if room, ok := c.browserStreams.Get(browserhost.ScopeForNative(tab.id), tab.id); ok {
				room.NativePresence(visible && tab.started && tab.id == active)
				room.NativeViewing(visible && tab.started && tab.id == active && tab.streamForeign)
			}
		}
	}
	application.InvokeSync(func() {
		geometry := C.CString(string(exclusions))
		defer C.free(unsafe.Pointer(geometry))
		for _, tab := range tabs {
			show := visible && tab.started && tab.id == active && rect.Width > 0 && rect.Height > 0
			C.browserShow(tab.view, C.bool(show))
			if rect.Width > 0 && rect.Height > 0 {
				C.browserFrame(tab.view, window.NativeWindow(), C.double(rect.X), C.double(rect.Y), C.double(rect.Width), C.double(rect.Height))
				if show {
					C.browserAppLayers(tab.view, geometry, C.double(rect.X), C.double(rect.Y))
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
	if c.browserStreams != nil {
		c.browserStreams.Forget(browserhost.ScopeForNative(id), id)
	}
	browserStreamOwners.Delete(id)
	c.mu.Lock()
	tab := c.browserTabs[id]
	delete(c.browserTabs, id)
	delete(c.browserRefs, id)
	if c.activeBrowser == id {
		c.activeBrowser = ""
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
	if c.browserStreams != nil {
		c.mu.Lock()
		ids := []string{}
		for id := range c.browserTabs {
			ids = append(ids, id)
		}
		c.mu.Unlock()
		for _, id := range ids {
			c.browserStreams.Forget(browserhost.ScopeForNative(id), id)
		}
	}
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
				browserStreamOwners.Delete(tab.id)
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
	ID           string             `json:"id"`
	URL          string             `json:"url"`
	Title        string             `json:"title"`
	CanGoBack    bool               `json:"canGoBack"`
	CanGoForward bool               `json:"canGoForward"`
	Stream       *browserhost.State `json:"stream,omitempty"`
	NativeDirect bool               `json:"nativeDirect"`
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
			states = append(states, browserTabState{ID: tab.id, URL: C.GoString(urlValue), Title: C.GoString(titleValue), CanGoBack: bool(C.browserCanGoBack(tab.view)), CanGoForward: bool(C.browserCanGoForward(tab.view))})
			C.free(unsafe.Pointer(urlValue))
			C.free(unsafe.Pointer(titleValue))
		}
	})
	if c.browserStreams != nil {
		for i := range states {
			if room, ok := c.browserStreams.Get(browserhost.ScopeForNative(states[i].ID), states[i].ID); ok {
				state := room.State()
				states[i].Stream = &state
			}
			for _, tab := range tabs {
				if tab.id == states[i].ID {
					states[i].NativeDirect = !tab.streamForeign
				}
			}
		}
	}
	return active, states
}
