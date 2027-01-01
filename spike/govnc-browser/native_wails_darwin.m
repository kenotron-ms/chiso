//go:build darwin && wails_spike

// Standalone qualification harness, matching desktop/browser_darwin.go's
// WKWebView-in-Wails layout. Never attaches to the installed Chiso process.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <objc/message.h>
#import <ApplicationServices/ApplicationServices.h>
#include "native_wails.h"

extern void wkReply(uint64_t request, void* bytes, int length, char* error);
static WKWebView *source, *peer, *shell;
static NSWindow *parent, *parking;
static BOOL peerSelected, streaming, experimental;
static double sourceScale = 1;
static BOOL remoteOwned;
static id inputMonitor;

static void reply(uint64_t request, id value, NSError* error) {
    if (error) { wkReply(request,NULL,0,(char*)error.localizedDescription.UTF8String); return; }
    NSData* data=[NSJSONSerialization dataWithJSONObject:value ?: @{} options:NSJSONWritingFragmentsAllowed error:&error];
    wkReply(request,(void*)data.bytes,(int)data.length,error ? (char*)error.localizedDescription.UTF8String : NULL);
}
static void setBool(id object, NSString* name, BOOL value) {
    SEL sel=NSSelectorFromString(name);
    if ([object respondsToSelector:sel]) ((void(*)(id,SEL,BOOL))objc_msgSend)(object,sel,value);
}
static NSRect browserRect(void) {
    NSRect bounds=parent.contentView.bounds;
    return NSMakeRect(0,0,bounds.size.width,MAX(200,bounds.size.height-52));
}
static WKWebView* findWebView(NSView* view) {
    if ([view isKindOfClass:WKWebView.class]) return (WKWebView*)view;
    for(NSView* child in view.subviews) { WKWebView* found=findWebView(child); if(found)return found; }
    return nil;
}
static void place(void) {
    if (streaming && peerSelected) {
        if (source.superview != parking.contentView) {
            [source removeFromSuperview]; [parking.contentView addSubview:source];
        }
        source.hidden=NO;
        [parking orderBack:nil];
    } else {
        if (source.superview != parent.contentView) {
            [source removeFromSuperview]; [parent.contentView addSubview:source];
        }
        source.hidden=peerSelected;
        if (!streaming) source.frame=browserRect();
        [parking orderOut:nil];
    }
    peer.hidden=!peerSelected;
    peer.frame=browserRect();
}
void wkSelect(int value) { peerSelected=value!=0; place(); }
void wkStreaming(int value) {
    streaming=value!=0;
    // Private API is deliberately opt-in and never changes any other process.
    if (experimental) setBool(source,@"_setWindowOcclusionDetectionEnabled:",!streaming);
    place();
}
void wkCreate(void* window, const char* url, int allowExperimental) {
    parent=(NSWindow*)window;
    shell=findWebView(parent.contentView);
    experimental=allowExperimental!=0;
    WKWebViewConfiguration* config=[[WKWebViewConfiguration alloc] init];
    config.websiteDataStore=[WKWebsiteDataStore nonPersistentDataStore];
    if (@available(macOS 14.0,*)) config.preferences.inactiveSchedulingPolicy=WKInactiveSchedulingPolicyNone;
    source=[[WKWebView alloc] initWithFrame:browserRect() configuration:config];
    peer=[[WKWebView alloc] initWithFrame:browserRect() configuration:config];
    [config release];
    [parent.contentView addSubview:source];
    [parent.contentView addSubview:peer];
    [source loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:[NSString stringWithUTF8String:url]]]];
    [peer loadHTMLString:@"<!doctype html><style>body{font:22px system-ui;background:#20242b;color:#ddd;padding:50px}</style><h1>Local peer tab</h1><p>The streamed tab keeps its own document.</p><input id='peer' value='Peer draft stays here'>" baseURL:nil];
    parking=[[NSWindow alloc] initWithContentRect:NSMakeRect(-16000,-16000,1280,720) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    parking.releasedWhenClosed=NO;
    parking.ignoresMouseEvents=YES;
    parking.collectionBehavior=NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorStationary;
    wkSelect(0);
    inputMonitor=[NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskAny handler:^NSEvent*(NSEvent* event) {
        if (!remoteOwned || !source || event.window != source.window) return event;
        if (event.type==NSEventTypeKeyDown || event.type==NSEventTypeKeyUp || event.type==NSEventTypeFlagsChanged) {
            NSResponder* first=source.window.firstResponder;
            return [first isKindOfClass:NSView.class] && [(NSView*)first isDescendantOf:source] ? nil : event;
        }
        NSEventMask mouse=NSEventMaskLeftMouseDown|NSEventMaskLeftMouseUp|NSEventMaskLeftMouseDragged|NSEventMaskRightMouseDown|NSEventMaskRightMouseUp|NSEventMaskRightMouseDragged|NSEventMaskOtherMouseDown|NSEventMaskOtherMouseUp|NSEventMaskOtherMouseDragged|NSEventMaskScrollWheel;
        if ((mouse & NSEventMaskFromType(event.type)) && NSPointInRect([source convertPoint:event.locationInWindow fromView:nil],source.bounds)) return nil;
        return event;
    }];
}
void wkSnapshot(uint64_t request) {
    if (!source) { reply(request,nil,[NSError errorWithDomain:@"prototype" code:1 userInfo:@{NSLocalizedDescriptionKey:@"Native tab unavailable"}]); return; }
    WKSnapshotConfiguration* config=[[WKSnapshotConfiguration alloc] init];
    // WebKit's private device scale override already scales snapshot pixels.
    // Applying client DPR to snapshotWidth as well produces a wasteful 4× image.
    config.snapshotWidth=@(experimental ? source.bounds.size.width : source.bounds.size.width*sourceScale/MAX(1,source.window.backingScaleFactor));
    [source takeSnapshotWithConfiguration:config completionHandler:^(NSImage* image,NSError* error) {
        CGImageRef cg=[image CGImageForProposedRect:NULL context:nil hints:nil];
        if (error || !cg) { reply(request,nil,error ?: [NSError errorWithDomain:@"prototype" code:2 userInfo:@{NSLocalizedDescriptionKey:@"Native snapshot unavailable"}]); return; }
        CGImageRetain(cg);
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE,0),^{ @autoreleasepool {
            NSBitmapImageRep* bitmap=[[NSBitmapImageRep alloc] initWithCGImage:cg];
            NSData* jpeg=[bitmap representationUsingType:NSBitmapImageFileTypeJPEG properties:@{NSImageCompressionFactor:@0.8}];
            wkReply(request,(void*)jpeg.bytes,(int)jpeg.length,jpeg ? NULL : "JPEG unavailable");
            [bitmap release]; CGImageRelease(cg);
        }});
    }];
    [config release];
}
static NSEventModifierFlags modifiers(NSDictionary* p) {
    int m=[p[@"modifiers"] intValue];
    return ((m&1)?NSEventModifierFlagOption:0)|((m&2)?NSEventModifierFlagControl:0)|((m&4)?NSEventModifierFlagCommand:0)|((m&8)?NSEventModifierFlagShift:0);
}
static void mouseInput(NSDictionary* p) {
    NSString* type=p[@"type"], *button=p[@"button"];
    NSPoint local=NSMakePoint([p[@"x"] doubleValue],[p[@"y"] doubleValue]);
    if (!source.isFlipped) local.y=source.bounds.size.height-local.y;
    NSPoint location=[source convertPoint:local toView:nil];
    NSView* target=[source hitTest:[source convertPoint:local toView:source.superview]] ?: source;
    if ([type isEqualToString:@"mouseWheel"]) {
        CGEventRef cg=CGEventCreateScrollWheelEvent(NULL,kCGScrollEventUnitPixel,2,-[p[@"deltaY"] intValue],-[p[@"deltaX"] intValue]);
        CGEventSetDoubleValueField(cg,kCGScrollWheelEventPointDeltaAxis1,-[p[@"deltaY"] doubleValue]);
        CGEventSetDoubleValueField(cg,kCGScrollWheelEventPointDeltaAxis2,-[p[@"deltaX"] doubleValue]);
        // CGEvent wheel factories otherwise use the Mac's hardware pointer and
        // omit the window. WebKit then hit-tests nested scrollers at the wrong
        // position. Attach this view's pointer/window without posting OS input.
        NSWindow* window=source.window;
        NSPoint screen=[window convertPointToScreen:location];
        CGFloat screenHeight=NSHeight(NSScreen.screens.firstObject.frame);
        CGPoint point=CGPointMake(screen.x-NSMinX(window.frame),screenHeight-screen.y+NSMinY(window.frame));
        CGEventSetLocation(cg,point);
        CGEventSetFlags(cg,(CGEventFlags)modifiers(p));
        CGEventSetTimestamp(cg,(CGEventTimestamp)(NSProcessInfo.processInfo.systemUptime*NSEC_PER_SEC));
        CGEventSetIntegerValueField(cg,kCGMouseEventWindowUnderMousePointer,window.windowNumber);
        CGEventSetIntegerValueField(cg,kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent,window.windowNumber);
        NSEvent* event=[NSEvent eventWithCGEvent:cg];
        // AppKit does not infer NSEvent.window from either public CGEvent field.
        // This guarded experimental host uses the same association as Chromium's
        // cocoa_test_event_utils (BSD-3-Clause; see THIRD_PARTY_NOTICES.txt).
        @try { [event setValue:window forKey:@"_window"]; }
        @catch(NSException* exception) { CFRelease(cg); @throw exception; }
        [target scrollWheel:event]; CFRelease(cg); return;
    }
    BOOL right=[button isEqualToString:@"right"];
    NSEventType native=NSEventTypeMouseMoved;
    if ([type isEqualToString:@"mousePressed"]) native=right?NSEventTypeRightMouseDown:NSEventTypeLeftMouseDown;
    else if ([type isEqualToString:@"mouseReleased"]) native=right?NSEventTypeRightMouseUp:NSEventTypeLeftMouseUp;
    else if ([p[@"buttons"] intValue]) native=right?NSEventTypeRightMouseDragged:NSEventTypeLeftMouseDragged;
    NSEvent* event=[NSEvent mouseEventWithType:native location:location modifierFlags:modifiers(p) timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:source.window.windowNumber context:nil eventNumber:0 clickCount:MAX(1,[p[@"clickCount"] intValue]) pressure:0];
    switch(native) {
        case NSEventTypeLeftMouseDown: [source.window makeFirstResponder:target]; [target mouseDown:event]; break;
        case NSEventTypeLeftMouseUp: [target mouseUp:event]; break;
        case NSEventTypeLeftMouseDragged: [target mouseDragged:event]; break;
        case NSEventTypeRightMouseDown: [target rightMouseDown:event]; break;
        case NSEventTypeRightMouseUp: [target rightMouseUp:event]; break;
        case NSEventTypeRightMouseDragged: [target rightMouseDragged:event]; break;
        default: [target mouseMoved:event];
    }
}
static void keyInput(NSDictionary* p) {
    NSString* type=p[@"type"], *key=p[@"key"] ?: @"", *text=p[@"text"] ?: @"";
    NSResponder* responder=source.window.firstResponder;
    if (![responder isKindOfClass:NSView.class] || ![(NSView*)responder isDescendantOf:source]) { [source.window makeFirstResponder:source]; responder=source.window.firstResponder; }
    if (![type isEqualToString:@"keyUp"]) {
        NSArray* commands=p[@"commands"];
        if (commands.count) {
            for (NSString* command in commands) [responder tryToPerform:NSSelectorFromString([command stringByAppendingString:@":"]) with:nil];
            return;
        }
    }
    NSDictionary* special=@{@"ArrowLeft":@0xF702,@"ArrowRight":@0xF703,@"ArrowUp":@0xF700,@"ArrowDown":@0xF701,@"Backspace":@0x7F,@"Delete":@0xF728,@"Enter":@13,@"Tab":@9,@"Escape":@27,@"Home":@0xF729,@"End":@0xF72B,@"PageUp":@0xF72C,@"PageDown":@0xF72D};
    NSString* chars=text.length?text:key;
    if (special[key]) { unichar ch=[special[key] unsignedShortValue]; chars=[NSString stringWithCharacters:&ch length:1]; }
    if (chars.length>2) chars=@"";
    NSEvent* event=[NSEvent keyEventWithType:[type isEqualToString:@"keyUp"]?NSEventTypeKeyUp:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:modifiers(p) timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:source.window.windowNumber context:nil characters:chars charactersIgnoringModifiers:chars isARepeat:[p[@"autoRepeat"] boolValue] keyCode:0];
    if ([type isEqualToString:@"keyUp"]) [responder keyUp:event]; else [responder keyDown:event];
}
void wkCommand(uint64_t request, const char* rawMethod, const char* rawParams) {
    @try {
    NSString* method=[NSString stringWithUTF8String:rawMethod];
    NSData* bytes=[[NSString stringWithUTF8String:rawParams] dataUsingEncoding:NSUTF8StringEncoding];
    NSDictionary* p=[NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil] ?: @{};
    if ([method isEqualToString:@"Runtime.evaluate"]) {
        static WKContentWorld *scrollWorld;
        static dispatch_once_t scrollOnce;
        dispatch_once(&scrollOnce,^{scrollWorld=[[WKContentWorld worldWithName:@"Chiso Native Scroll Probe"] retain];});
        WKContentWorld* world=[p[@"world"] isEqualToString:@"scroll"] ? scrollWorld : [p[@"world"] isEqualToString:@"cursor"] ? [WKContentWorld worldWithName:@"Chiso Native Cursor Probe"] : WKContentWorld.pageWorld;
        [source evaluateJavaScript:p[@"expression"] inFrame:nil inContentWorld:world completionHandler:^(id value,NSError* error) { reply(request,@{@"result":@{@"value":value ?: NSNull.null}},error); }]; return;
    }
    if ([method isEqualToString:@"Prototype.hostButton"]) {
        NSString* button=p[@"button"];
        if(!shell || ![@[@"source",@"peer",@"local"] containsObject:button]) { reply(request,nil,[NSError errorWithDomain:@"prototype" code:5 userInfo:@{NSLocalizedDescriptionKey:@"Host button unavailable"}]); return; }
        NSString* script=[NSString stringWithFormat:@"document.getElementById('%@').click(); true",button];
        [shell evaluateJavaScript:script completionHandler:^(id value,NSError* error){reply(request,@{@"clicked":value ?: @NO},error);}]; return;
    }
    if ([method isEqualToString:@"Page.getNavigationHistory"]) {
        NSMutableArray* entries=[NSMutableArray array]; NSInteger index=0;
        for (WKBackForwardListItem* item in source.backForwardList.backList) [entries addObject:@{@"id":@(index++),@"url":item.URL.absoluteString ?: @"",@"title":item.title ?: @""}];
        NSInteger current=index;
        [entries addObject:@{@"id":@(index++),@"url":source.URL.absoluteString ?: @"",@"title":source.title ?: @"Native tab"}];
        for (WKBackForwardListItem* item in source.backForwardList.forwardList) [entries addObject:@{@"id":@(index++),@"url":item.URL.absoluteString ?: @"",@"title":item.title ?: @""}];
        reply(request,@{@"currentIndex":@(current),@"entries":entries},nil); return;
    }
    if ([method isEqualToString:@"Page.navigate"]) [source loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:p[@"url"]]]];
    else if ([method isEqualToString:@"Page.reload"]) [source reload];
    else if ([method isEqualToString:@"Page.navigateToHistoryEntry"]) { NSInteger offset=[p[@"entryId"] integerValue]-(NSInteger)source.backForwardList.backList.count; WKBackForwardListItem* item=[source.backForwardList itemAtIndex:offset]; if(item)[source goToBackForwardListItem:item]; }
    else if ([method isEqualToString:@"Browser.getWindowForTarget"]) { reply(request,@{@"windowId":@1},nil); return; }
    else if ([method isEqualToString:@"Browser.setWindowBounds"]) { /* Surface size is set by metrics, never the user's main window. */ }
    else if ([method isEqualToString:@"Emulation.setDeviceMetricsOverride"]) {
        sourceScale=[p[@"deviceScaleFactor"] doubleValue];
        source.frame=NSMakeRect(0,0,[p[@"width"] doubleValue],[p[@"height"] doubleValue]);
        SEL sel=NSSelectorFromString(@"_setOverrideDeviceScaleFactor:");
        if (experimental && [source respondsToSelector:sel]) ((void(*)(id,SEL,CGFloat))objc_msgSend)(source,sel,sourceScale);
    }
    else if ([method isEqualToString:@"Input.dispatchMouseEvent"]) mouseInput(p);
    else if ([method isEqualToString:@"Input.dispatchKeyEvent"]) keyInput(p);
    else if ([method isEqualToString:@"Input.insertText"]) { id responder=source.window.firstResponder; if([responder respondsToSelector:@selector(insertText:replacementRange:)]) [responder insertText:p[@"text"] replacementRange:NSMakeRange(NSNotFound,0)]; }
    else if ([method isEqualToString:@"Prototype.hostTab"]) wkSelect([p[@"peer"] boolValue]);
    else if ([method isEqualToString:@"Prototype.control"]) remoteOwned=[p[@"remote"] boolValue];
    else if ([method isEqualToString:@"Prototype.state"]) { reply(request,@{@"peerSelected":@(peerSelected),@"streaming":@(streaming),@"experimental":@(experimental),@"remoteOwned":@(remoteOwned),@"sourceHidden":@(source.hidden),@"sourceOffscreen":@(source.window==parking)},nil); return; }
    else { reply(request,nil,[NSError errorWithDomain:@"prototype" code:3 userInfo:@{NSLocalizedDescriptionKey:@"Native command unavailable"}]); return; }
    reply(request,@{},nil);
    } @catch(NSException* exception) { reply(request,nil,[NSError errorWithDomain:@"prototype" code:4 userInfo:@{NSLocalizedDescriptionKey:exception.reason ?: @"Native input unavailable"}]); }
}
void wkClose(void) {
    if (inputMonitor) { [NSEvent removeMonitor:inputMonitor]; inputMonitor=nil; }
    [source stopLoading]; [peer stopLoading]; [source removeFromSuperview]; [peer removeFromSuperview];
    [source release]; [peer release]; source=nil; peer=nil;
    [parking close]; [parking release]; parking=nil;
}
