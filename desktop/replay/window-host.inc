// Inserted in the disposable runner's desktop build by window-overlay.py.
@interface ReplayWindow : NSWindow
@end
@implementation ReplayWindow
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

static NSString* replayPath(NSString* name) {
    NSString* dir = NSProcessInfo.processInfo.environment[@"REPLAY_WINDOW_OUTPUT"];
    return [dir stringByAppendingPathComponent:name];
}
static void replayHost(ChisoUtilityBrowser* view, BOOL capture) {
    if (capture && !view->replayWindow) {
        NSNumber* wanted = @([NSProcessInfo.processInfo.environment[@"REPLAY_DISPLAY"] intValue]);
        NSScreen* screen = nil;
        for (NSScreen* s in NSScreen.screens)
            if ([s.deviceDescription[@"NSScreenNumber"] isEqual:wanted]) screen = s;
        if (!screen) return;
        NSWindow* local = view.window;
        // Keep the locally focused window on the runner's original screen in both conditions.
        if ([NSProcessInfo.processInfo.environment[@"REPLAY_PRIMARY"] isEqual:@"true"] &&
            [local.screen.deviceDescription[@"NSScreenNumber"] isEqual:wanted]) {
            for (NSScreen* other in NSScreen.screens) {
                if ([other.deviceDescription[@"NSScreenNumber"] isEqual:wanted]) continue;
                [local setFrameOrigin:NSMakePoint(floor(NSMidX(other.frame)-NSWidth(local.frame)/2),
                                                  floor(NSMidY(other.frame)-NSHeight(local.frame)/2))];
                break;
            }
        }
        NSRect frame = NSMakeRect(0, 0, 1280, 800);
        NSWindow* w = [[ReplayWindow alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless
                                                       backing:NSBackingStoreBuffered defer:NO];
        w.releasedWhenClosed = NO;
        w.hasShadow = NO;
        w.ignoresMouseEvents = YES;
        w.title = @"Replay retained document";
        [w setFrameOrigin:NSMakePoint(floor(NSMidX(screen.frame)-640), floor(NSMidY(screen.frame)-400))];
        view->replayParent = [view.superview retain];
        [view removeFromSuperview];
        [w.contentView addSubview:view];
        view.frame = w.contentView.bounds;
        view->replayWindow = w;
        [w orderFrontRegardless];
        NSView* badge = [[NSView alloc] initWithFrame:NSMakeRect(40,40,96,96)];
        badge.wantsLayer = YES;
        badge.layer.backgroundColor = NSColor.magentaColor.CGColor;
        [local.contentView addSubview:badge positioned:NSWindowAbove relativeTo:nil];
        view->replayBadge = badge;
        NSDictionary* meta = @{@"window":@(w.windowNumber), @"local":@(local.windowNumber),
            @"pid":@(NSProcessInfo.processInfo.processIdentifier), @"display":w.screen.deviceDescription[@"NSScreenNumber"] ?: @0,
            @"localDisplay":local.screen.deviceDescription[@"NSScreenNumber"] ?: @0, @"wanted":wanted, @"frame":NSStringFromRect(w.frame), @"scale":@(w.backingScaleFactor),
            @"key":@(w.isKeyWindow), @"localKey":@(local.isKeyWindow)};
        [[NSJSONSerialization dataWithJSONObject:meta options:0 error:nil] writeToFile:replayPath(@"window.json") atomically:YES];
    } else if (!capture && view->replayWindow) {
        NSWindow* w = view->replayWindow;
        [w orderOut:nil];
        [view removeFromSuperview];
        [view->replayParent addSubview:view];
        [view->replayParent release];
        view->replayParent = nil;
        [view->replayBadge removeFromSuperview];
        [view->replayBadge release];
        [w close];
        [w release];
        view->replayWindow = nil;
        [@"detached" writeToFile:replayPath(@"detached") atomically:YES encoding:NSUTF8StringEncoding error:nil];
    }
}
