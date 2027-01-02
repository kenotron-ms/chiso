// Native tab capture/input. These functions act only on Chiso-owned views.
// Private WebKit/AppKit calls are guarded; failures never fall back to global
// screen capture, hardware-pointer input, or another browser instance.
extern void chisoBrowserStreamResult(uint64_t request, void* bytes, int length, char* error);
extern int chisoBrowserNativeInput(char* id);

@implementation ChisoBrowserPreview
- (NSView*)hitTest:(NSPoint)point {
    if(!owner)return nil;
    NSPoint local=[self convertPoint:point fromView:self.superview];
    if(self.isFlipped)local.y=self.bounds.size.height-local.y;
    for(NSDictionary* region in owner->appRegions){NSRect r=NSRectFromString(region[@"rect"]);if([[NSBezierPath bezierPathWithRoundedRect:r xRadius:[region[@"radius"] doubleValue] yRadius:[region[@"radius"] doubleValue]] containsPoint:local])return nil;}
    return [super hitTest:point];
}
@end

static void streamBool(id object,NSString* name,BOOL value){SEL sel=NSSelectorFromString(name);if([object respondsToSelector:sel])((void(*)(id,SEL,BOOL))objc_msgSend)(object,sel,value);}
static void streamScale(ChisoUtilityBrowser* browser,CGFloat scale){SEL sel=NSSelectorFromString(@"_setOverrideDeviceScaleFactor:");if([browser respondsToSelector:sel])((void(*)(id,SEL,CGFloat))objc_msgSend)(browser,sel,scale);browser->streamScale=scale;}
static NSView* browserPaintSurface(void* pointer){ChisoUtilityBrowser* b=pointer;return b->streamForeign?b->streamPreview:b;}
static void browserStreamArrange(void* pointer){
    ChisoUtilityBrowser* b=pointer;
    BOOL active=b->streamVisible||b->streamViewed||b->streamAgent;
    BOOL park=b->streamForeign||!b->streamVisible;
    streamBool(b,@"_setWindowOcclusionDetectionEnabled:",!active);
    b->streamPreview.hidden=!(b->streamVisible&&b->streamForeign);
    b->appShadows.hidden=!b->streamVisible;
    if(park){
        NSSize size=b.bounds.size;
        if(b.superview!=b->streamParking.contentView){[b removeFromSuperview];[b->streamParking.contentView addSubview:b];b.frame=NSMakeRect(0,0,size.width,size.height);}
        b.hidden=!active;
        if(active)[b->streamParking orderBack:nil];else[b->streamParking orderOut:nil];
    }else{
        if(b.superview!=b->streamParent.contentView){[b removeFromSuperview];[b->streamParent.contentView addSubview:b positioned:NSWindowBelow relativeTo:b->streamPreview];}
        b.frame=b->streamLocalFrame;b.hidden=NO;[b->streamParking orderOut:nil];
    }
}
static void browserStreamInitialize(void* pointer,void* window,const char* tabID){
    ChisoUtilityBrowser* b=pointer;b->streamParent=[(NSWindow*)window retain];b->streamID=strdup(tabID);b->streamLocalFrame=b.frame;
    b->streamParking=[[NSWindow alloc] initWithContentRect:NSMakeRect(-16000,-16000,1280,720) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    b->streamParking.releasedWhenClosed=NO;b->streamParking.ignoresMouseEvents=YES;
    b->streamPreview=[[ChisoBrowserPreview alloc] initWithFrame:b.frame];((ChisoBrowserPreview*)b->streamPreview)->owner=b;
    b->streamPreview.imageScaling=NSImageScaleProportionallyUpOrDown;b->streamPreview.hidden=YES;b->streamPreview.wantsLayer=YES;
    [b->streamParent.contentView addSubview:b->streamPreview positioned:NSWindowBelow relativeTo:b->appShadows];
    b->streamInputMonitor=[NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskAny handler:^NSEvent*(NSEvent* event){
        if(event.window!=b->streamParent||!b->streamVisible)return event;
        BOOL key=event.type==NSEventTypeKeyDown;
        BOOL pointer=event.type==NSEventTypeLeftMouseDown||event.type==NSEventTypeRightMouseDown||event.type==NSEventTypeOtherMouseDown||event.type==NSEventTypeScrollWheel;
        if(!key&&!pointer)return event;
        NSView* surface=browserPaintSurface(b);NSPoint p=[surface convertPoint:event.locationInWindow fromView:nil];
        if(key){id responder=event.window.firstResponder;if(![responder isKindOfClass:NSView.class]||![(NSView*)responder isDescendantOf:b])return event;}
        else {if(!NSPointInRect(p,surface.bounds))return event;NSPoint maskPoint=p;if(surface.isFlipped)maskPoint.y=surface.bounds.size.height-maskPoint.y;for(NSDictionary* region in b->appRegions){if(NSPointInRect(maskPoint,NSRectFromString(region[@"rect"])))return event;}}
        if(b->streamForeign)return nil;
        return chisoBrowserNativeInput(b->streamID)?event:nil;
    }];
}
static void browserStreamDestroy(void* pointer){
    ChisoUtilityBrowser* b=pointer;if(b->streamInputMonitor){[NSEvent removeMonitor:b->streamInputMonitor];b->streamInputMonitor=nil;}
    ((ChisoBrowserPreview*)b->streamPreview)->owner=nil;[b->streamPreview removeFromSuperview];[b->streamPreview release];b->streamPreview=nil;
    [b removeFromSuperview];[b->streamParking close];[b->streamParking release];b->streamParking=nil;
    [b->streamParent release];b->streamParent=nil;free(b->streamID);b->streamID=NULL;
}
void browserStreamSetViewed(void* pointer,int viewed){ChisoUtilityBrowser* b=pointer;b->streamViewed=viewed!=0;browserStreamArrange(b);}
void browserStreamSetAgent(void* pointer,int active){ChisoUtilityBrowser* b=pointer;b->streamAgent=active!=0;browserStreamArrange(b);}
void browserStreamSetControl(void* pointer,int kind){
    ChisoUtilityBrowser* b=pointer;
    if(kind==1){b->streamForeign=NO;streamScale(b,0);}else if(kind==2||kind==3){b->streamForeign=YES;}
    b->streamAgent=kind==3;[b->appLayerKey release];b->appLayerKey=nil;b.layer.mask=nil;b->streamPreview.layer.mask=nil;browserStreamArrange(b);
}
void browserStreamResize(void* pointer,double width,double height,double scale){ChisoUtilityBrowser* b=pointer;if(b->streamForeign){b.frame=NSMakeRect(0,0,width,height);streamScale(b,scale);}browserStreamArrange(b);}
void browserStreamSnapshot(void* pointer,uint64_t request){
    ChisoUtilityBrowser* b=pointer;WKSnapshotConfiguration* config=[[WKSnapshotConfiguration alloc] init];config.snapshotWidth=@(b.bounds.size.width);
    [b takeSnapshotWithConfiguration:config completionHandler:^(NSImage* image,NSError* error){
        CGImageRef cg=[image CGImageForProposedRect:NULL context:nil hints:nil];
        if(error||!cg){chisoBrowserStreamResult(request,NULL,0,"Browser frame unavailable");return;}
        if(b->streamPreview&&!b->streamPreview.hidden)b->streamPreview.image=image;
        CGImageRetain(cg);dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE,0),^{@autoreleasepool{
            NSBitmapImageRep* bitmap=[[NSBitmapImageRep alloc] initWithCGImage:cg];NSData* jpeg=[bitmap representationUsingType:NSBitmapImageFileTypeJPEG properties:@{NSImageCompressionFactor:@0.8}];
            chisoBrowserStreamResult(request,(void*)jpeg.bytes,(int)jpeg.length,jpeg?NULL:"Browser frame unavailable");[bitmap release];CGImageRelease(cg);
        }});
    }];[config release];
}
static NSEventModifierFlags streamModifiers(NSDictionary* p){int m=[p[@"modifiers"] intValue];return ((m&1)?NSEventModifierFlagOption:0)|((m&2)?NSEventModifierFlagControl:0)|((m&4)?NSEventModifierFlagCommand:0)|((m&8)?NSEventModifierFlagShift:0);}
static void streamMouse(ChisoUtilityBrowser* source,NSDictionary* p){
    NSString* type=p[@"type"],*button=p[@"button"];NSPoint local=NSMakePoint([p[@"x"] doubleValue],[p[@"y"] doubleValue]);if(!source.isFlipped)local.y=source.bounds.size.height-local.y;
    NSPoint location=[source convertPoint:local toView:nil];NSView* target=[source hitTest:[source convertPoint:local toView:source.superview]]?:source;
    if([type isEqualToString:@"mouseWheel"]){
        CGEventRef cg=CGEventCreateScrollWheelEvent(NULL,kCGScrollEventUnitPixel,2,-[p[@"deltaY"] intValue],-[p[@"deltaX"] intValue]);
        CGEventSetDoubleValueField(cg,kCGScrollWheelEventPointDeltaAxis1,-[p[@"deltaY"] doubleValue]);CGEventSetDoubleValueField(cg,kCGScrollWheelEventPointDeltaAxis2,-[p[@"deltaX"] doubleValue]);
        NSWindow* window=source.window;NSPoint screen=[window convertPointToScreen:location];CGFloat screenHeight=NSHeight(NSScreen.screens.firstObject.frame);
        CGEventSetLocation(cg,CGPointMake(screen.x-NSMinX(window.frame),screenHeight-screen.y+NSMinY(window.frame)));CGEventSetFlags(cg,(CGEventFlags)streamModifiers(p));CGEventSetTimestamp(cg,(CGEventTimestamp)(NSProcessInfo.processInfo.systemUptime*NSEC_PER_SEC));
        CGEventSetIntegerValueField(cg,kCGMouseEventWindowUnderMousePointer,window.windowNumber);CGEventSetIntegerValueField(cg,kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent,window.windowNumber);
        NSEvent* event=[NSEvent eventWithCGEvent:cg];@try{[event setValue:window forKey:@"_window"];}@catch(NSException* e){CFRelease(cg);@throw e;}[target scrollWheel:event];CFRelease(cg);return;
    }
    BOOL right=[button isEqualToString:@"right"];NSEventType native=NSEventTypeMouseMoved;
    if([type isEqualToString:@"mousePressed"])native=right?NSEventTypeRightMouseDown:NSEventTypeLeftMouseDown;
    else if([type isEqualToString:@"mouseReleased"])native=right?NSEventTypeRightMouseUp:NSEventTypeLeftMouseUp;
    else if([p[@"buttons"] intValue])native=right?NSEventTypeRightMouseDragged:NSEventTypeLeftMouseDragged;
    NSEvent* event=[NSEvent mouseEventWithType:native location:location modifierFlags:streamModifiers(p) timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:source.window.windowNumber context:nil eventNumber:0 clickCount:MAX(1,[p[@"clickCount"] intValue]) pressure:0];
    switch(native){case NSEventTypeLeftMouseDown:[source.window makeFirstResponder:target];[target mouseDown:event];break;case NSEventTypeLeftMouseUp:[target mouseUp:event];break;case NSEventTypeLeftMouseDragged:[target mouseDragged:event];break;case NSEventTypeRightMouseDown:[target rightMouseDown:event];break;case NSEventTypeRightMouseUp:[target rightMouseUp:event];break;case NSEventTypeRightMouseDragged:[target rightMouseDragged:event];break;default:[target mouseMoved:event];}
}
static void streamKey(ChisoUtilityBrowser* source,NSDictionary* p){
    NSString* type=p[@"type"],*key=p[@"key"]?:@"",*text=p[@"text"]?:@"";NSResponder* responder=source.window.firstResponder;
    if(![responder isKindOfClass:NSView.class]||![(NSView*)responder isDescendantOf:source]){[source.window makeFirstResponder:source];responder=source.window.firstResponder;}
    if(![type isEqualToString:@"keyUp"]){NSArray* commands=p[@"commands"];if(commands.count){for(NSString* command in commands)[responder tryToPerform:NSSelectorFromString([command stringByAppendingString:@":"]) with:nil];return;}}
    NSDictionary* special=@{@"ArrowLeft":@0xF702,@"ArrowRight":@0xF703,@"ArrowUp":@0xF700,@"ArrowDown":@0xF701,@"Backspace":@0x7F,@"Delete":@0xF728,@"Enter":@13,@"Tab":@9,@"Escape":@27,@"Home":@0xF729,@"End":@0xF72B,@"PageUp":@0xF72C,@"PageDown":@0xF72D};
    NSString* chars=text.length?text:key;if(special[key]){unichar ch=[special[key] unsignedShortValue];chars=[NSString stringWithCharacters:&ch length:1];}if(chars.length>2)chars=@"";
    NSEvent* event=[NSEvent keyEventWithType:[type isEqualToString:@"keyUp"]?NSEventTypeKeyUp:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:streamModifiers(p) timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:source.window.windowNumber context:nil characters:chars charactersIgnoringModifiers:chars isARepeat:[p[@"autoRepeat"] boolValue] keyCode:0];
    if([type isEqualToString:@"keyUp"])[responder keyUp:event];else[responder keyDown:event];
}
int browserStreamInput(void* pointer,const char* kind,const char* json){@try{ChisoUtilityBrowser* source=pointer;NSDictionary* p=[NSJSONSerialization JSONObjectWithData:[[NSString stringWithUTF8String:json] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];NSString* input=[NSString stringWithUTF8String:kind];if([input isEqualToString:@"mouse"])streamMouse(source,p);else if([input isEqualToString:@"key"])streamKey(source,p);else if([input isEqualToString:@"text"]){id responder=source.window.firstResponder;if([responder respondsToSelector:@selector(insertText:replacementRange:)])[responder insertText:p[@"text"] replacementRange:NSMakeRange(NSNotFound,0)];}return 1;}@catch(NSException* error){return 0;}}
