// Disposable macOS CI fixture. Virtual mode construction follows Chromium's
// ui/display/mac/test/virtual_display_util_mac.mm. Never linked into Chiso.
#import <AppKit/AppKit.h>
#import <CoreVideo/CoreVideo.h>

@interface DisplayDescriptor : NSObject
@property NSString *name;
@property unsigned vendorID;
@property unsigned productID;
@property unsigned serialNum;
@property unsigned serialNumber;
@property unsigned maxPixelsWide;
@property unsigned maxPixelsHigh;
@property CGSize sizeInMillimeters;
@property CGPoint redPrimary;
@property CGPoint greenPrimary;
@property CGPoint bluePrimary;
@property CGPoint whitePoint;
@property dispatch_queue_t queue;
@end
@interface DisplayHandle : NSObject
- (instancetype)initWithDescriptor:(DisplayDescriptor *)descriptor;
@property(readonly) CGDirectDisplayID displayID;
- (BOOL)applySettings:(id)settings;
@end
@interface DisplaySettings : NSObject
@property unsigned hiDPI;
@property NSArray *modes;
@end
@interface DisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned)width height:(unsigned)height refreshRate:(double)rate;
@end

static NSString *output;
static void save(NSString *name, id value) {
    NSError *error = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:&error];
    if (![data writeToFile:[output stringByAppendingPathComponent:name] options:NSDataWritingAtomic error:&error]) {
        NSLog(@"Cannot write %@: %@", name, error);
        exit(1);
    }
}
static NSDictionary *describe(CGDisplayModeRef mode) {
    return @{@"id": @(CGDisplayModeGetIODisplayModeID(mode)),
             @"width": @(CGDisplayModeGetWidth(mode)), @"height": @(CGDisplayModeGetHeight(mode)),
             @"pixelsWide": @(CGDisplayModeGetPixelWidth(mode)), @"pixelsHigh": @(CGDisplayModeGetPixelHeight(mode)),
             @"hz": @(CGDisplayModeGetRefreshRate(mode))};
}
static NSDictionary *topology(void) {
    CGDirectDisplayID displays[32];
    uint32_t count = 0;
    if (CGGetOnlineDisplayList(32, displays, &count) != kCGErrorSuccess) return @{};
    NSMutableDictionary *result = [NSMutableDictionary dictionary];
    for (uint32_t i = 0; i < count; i++) {
        CGDirectDisplayID d = displays[i];
        CGDisplayModeRef mode = CGDisplayCopyDisplayMode(d);
        result[@(d).stringValue] = @{@"mode":mode ? describe(mode) : @{},
            @"bounds":NSStringFromRect(CGDisplayBounds(d)), @"mirrors":@(CGDisplayMirrorsDisplay(d)),
            @"main":@(CGDisplayIsMain(d))};
        if (mode) CGDisplayModeRelease(mode);
    }
    return result;
}
static DisplayHandle *createOutput(void) {
    DisplayDescriptor *desc = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
    desc.name = @"Replay motion calibration";
    desc.vendorID = 505;
    desc.productID = 70;
    desc.serialNum = desc.serialNumber = 70705;
    desc.maxPixelsWide = 1600;
    desc.maxPixelsHigh = 1000;
    desc.sizeInMillimeters = CGSizeMake(400, 250);
    desc.whitePoint = CGPointMake(.3127,.329);
    desc.redPrimary = CGPointMake(.64,.33);
    desc.greenPrimary = CGPointMake(.3,.6);
    desc.bluePrimary = CGPointMake(.15,.06);
    desc.queue = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
    DisplayHandle *display = [(DisplayHandle *)[NSClassFromString(@"CGVirtualDisplay") alloc] initWithDescriptor:desc];
    save(@"virtual-init.json", @{@"created":@(display != nil), @"id":@(display.displayID)});
    DisplayMode *mode = [(DisplayMode *)[NSClassFromString(@"CGVirtualDisplayMode") alloc]
                            initWithWidth:1600 height:1000 refreshRate:60];
    DisplaySettings *settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
    settings.hiDPI = 0;
    if (!display || !mode || !settings) return nil;
    settings.modes = @[mode];
    BOOL applied = [display applySettings:settings];
    save(@"virtual-settings.json", @{@"applied":@(applied)});
    return applied ? display : nil;
}

static struct { uint64_t actual, scheduled; } ticks[12000];
static NSUInteger nticks;
static CVReturn recordTick(CVDisplayLinkRef link, const CVTimeStamp *now,
        const CVTimeStamp *next, CVOptionFlags inFlags, CVOptionFlags *outFlags, void *context) {
    if (nticks < 12000) {
        ticks[nticks].actual = CVGetCurrentHostTime();
        ticks[nticks++].scheduled = next->hostTime;
    }
    return kCVReturnSuccess;
}
// Only operate on the hosted runner's original display and our virtual output.
static CGError placePair(CGDirectDisplayID original, CGPoint originalOrigin,
                         CGDirectDisplayID virtualID, CGPoint virtualOrigin) {
    CGDisplayConfigRef config = NULL;
    CGError err = CGBeginDisplayConfiguration(&config);
    if (err != kCGErrorSuccess) return err;
    err = CGConfigureDisplayOrigin(config, original, originalOrigin.x, originalOrigin.y);
    if (err == kCGErrorSuccess)
        err = CGConfigureDisplayOrigin(config, virtualID, virtualOrigin.x, virtualOrigin.y);
    if (err == kCGErrorSuccess) return CGCompleteDisplayConfiguration(config, kCGConfigureForAppOnly);
    CGCancelDisplayConfiguration(config);
    return err;
}

// Stop the link before reading the callback journal. Start a fresh journal for the case.
static BOOL checkRefresh(CGDirectDisplayID target, CVDisplayLinkRef link) {
    [NSThread sleepForTimeInterval:2];
    CVDisplayLinkStop(link);
    NSMutableArray *arrivals = [NSMutableArray array];
    double frequency = CVGetHostClockFrequency();
    for (NSUInteger i = 1; i < nticks; i++)
        [arrivals addObject:@(1000.0 * (ticks[i].actual - ticks[i-1].actual) / frequency)];
    NSArray *sorted = [arrivals sortedArrayUsingSelector:@selector(compare:)];
    double medianMs = sorted.count ? [sorted[sorted.count/2] doubleValue] : 0;
    BOOL verified = CGMainDisplayID() == target && CGDisplayIsMain(target) &&
                    arrivals.count >= 90 && medianMs >= 15 && medianMs <= 18.5;
    save(@"primary-refresh.json", @{@"display":@(target), @"main":@(CGMainDisplayID()),
         @"intervalsMs":arrivals, @"medianMs":@(medianMs), @"verified":@(verified)});
    nticks = 0;
    return verified;
}

static int runProbe(NSString *binary) {
    NSDictionary *original = topology();
    save(@"before.json", original);
    CGDirectDisplayID target = 0;
    CGDisplayModeRef chosen = NULL, previous = NULL;
    NSMutableDictionary *inventory = [NSMutableDictionary dictionary];
    for (NSString *key in original) {
        CGDirectDisplayID d = key.intValue;
        NSDictionary *opts = @{(__bridge NSString *)kCGDisplayShowDuplicateLowResolutionModes:@YES};
        NSArray *modes = CFBridgingRelease(CGDisplayCopyAllDisplayModes(d, (__bridge CFDictionaryRef)opts));
        NSMutableArray *rows = [NSMutableArray array];
        for (id obj in modes) {
            CGDisplayModeRef m = (__bridge CGDisplayModeRef)obj;
            [rows addObject:describe(m)];
            size_t w = CGDisplayModeGetWidth(m), h = CGDisplayModeGetHeight(m);
            if (!NSProcessInfo.processInfo.environment[@"REPLAY_VIRTUAL_ONLY"] && !chosen && fabs(CGDisplayModeGetRefreshRate(m)-60) < .5 &&
                w >= 1280 && h >= 800 && CGDisplayModeGetPixelWidth(m) == w &&
                CGDisplayModeGetPixelHeight(m) == h && CGDisplayModeIsUsableForDesktopGUI(m)) {
                target = d;
                chosen = CGDisplayModeRetain(m);
            }
        }
        inventory[key] = rows;
    }
    save(@"modes.json", inventory);
    if ([binary isEqual:@"--modes"]) {
        if (chosen) CGDisplayModeRelease(chosen);
        return 0;
    }
    int status = 1;
    __attribute__((objc_precise_lifetime)) DisplayHandle *virtualDisplay = nil;
    BOOL primaryCase = [NSProcessInfo.processInfo.environment[@"REPLAY_PRIMARY"] isEqual:@"true"];
    CGDirectDisplayID originalMain = CGMainDisplayID();
    CGPoint oldMainOrigin = CGDisplayBounds(originalMain).origin, oldVirtualOrigin = CGPointZero;
    BOOL layoutChanged = NO;
    @try {
        if (chosen) {
            previous = CGDisplayCopyDisplayMode(target);
            if (!previous) return 1;
            CGError err = CGDisplaySetDisplayMode(target, chosen, NULL);
            save(@"select-mode.json", @{@"id":@(target), @"mode":describe(chosen), @"error":@(err)});
            if (err != kCGErrorSuccess) return 1;
        } else {
            virtualDisplay = createOutput();
            target = virtualDisplay.displayID;
            if (!target) return 1;
        }
        [NSThread sleepForTimeInterval:2];
        if (primaryCase) {
            NSDictionary *beforeSwitch = topology();
            save(@"before-switch.json", beforeSwitch);
            if (!virtualDisplay || original.count != 1 || beforeSwitch.count != 2 ||
                !CGDisplayIsMain(originalMain) || CGDisplayIsInMirrorSet(target)) return 1;
            oldVirtualOrigin = CGDisplayBounds(target).origin;
            // Preserve the displays' relative positions while moving the global origin.
            CGPoint shifted = CGPointMake(oldMainOrigin.x - oldVirtualOrigin.x,
                                          oldMainOrigin.y - oldVirtualOrigin.y);
            CGError err = placePair(originalMain, shifted, target, CGPointZero);
            layoutChanged = (err == kCGErrorSuccess);
            [NSThread sleepForTimeInterval:2];
            NSDictionary *placed = topology();
            save(@"primary-switch.json", @{@"error":@(err), @"target":@(target),
                 @"main":@(CGMainDisplayID()), @"topology":placed});
            NSDictionary *mode = placed[@(target).stringValue][@"mode"];
            if (!layoutChanged || CGMainDisplayID() != target ||
                [mode[@"pixelsWide"] intValue] != 1600 || [mode[@"pixelsHigh"] intValue] != 1000 ||
                fabs([mode[@"hz"] doubleValue] - 60) > .5) return 1;
        }
        save(@"selected.json", @{@"display":@(target), @"virtual":@(virtualDisplay != nil), @"topology":topology()});
        CVDisplayLinkRef link = NULL;
        CVReturn linkResult = CVDisplayLinkCreateWithCGDisplay(target, &link);
        if (linkResult == kCVReturnSuccess) {
            linkResult = CVDisplayLinkSetOutputCallback(link, recordTick, NULL);
            if (linkResult == kCVReturnSuccess) linkResult = CVDisplayLinkStart(link);
        }
        if (primaryCase) {
            BOOL ready = linkResult == kCVReturnSuccess && checkRefresh(target, link);
            if (ready) linkResult = CVDisplayLinkStart(link);
            if (!ready || linkResult != kCVReturnSuccess) {
                save(@"primary-link-error.json", @{@"cvReturn":@(linkResult), @"refreshVerified":@(ready)});
                if (link) CVDisplayLinkRelease(link);
                return 1;
            }
        }
        NSTask *task = [NSTask new];
        task.executableURL = [NSURL fileURLWithPath:binary];
        task.arguments = @[output, @(target).stringValue];
        NSError *error = nil;
        if ([task launchAndReturnError:&error]) {
            [task waitUntilExit];
            status = task.terminationStatus;
            save(@"child-exit.json", @{@"pid":@(task.processIdentifier), @"executable":binary,
                                       @"running":@(task.running), @"status":@(status),
                                       @"reason":@(task.terminationReason)});
        } else NSLog(@"Probe launch failed: %@", error);
        if (link) {
            CVDisplayLinkStop(link);
            CVDisplayLinkRelease(link);
        }
        NSMutableArray *samples = [NSMutableArray array];
        for (NSUInteger i = 0; i < nticks; i++)
            [samples addObject:@[@(ticks[i].actual), @(ticks[i].scheduled)]];
        save(@"refresh.json", @{@"cvReturn":@(linkResult), @"frequency":@(CVGetHostClockFrequency()), @"ticks":samples});
    } @finally {
        if (layoutChanged) {
            CGError err = placePair(originalMain, oldMainOrigin, target, oldVirtualOrigin);
            save(@"restore-layout.json", @{@"error":@(err), @"topology":topology()});
            if (err != kCGErrorSuccess) status = 1;
        }
        if (previous) {
            CGError err = CGDisplaySetDisplayMode(target, previous, NULL);
            save(@"restore-mode.json", @{@"error":@(err)});
            CGDisplayModeRelease(previous);
        }
        if (chosen) CGDisplayModeRelease(chosen);
        virtualDisplay = nil;
    }
    return status;
}
int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 3 || ![NSProcessInfo.processInfo.environment[@"GITHUB_REF"]
                isEqual:@"refs/heads/experiment/browser-factory-replay"] ||
                ![NSProcessInfo.processInfo.environment[@"RUNNER_ENVIRONMENT"] isEqual:@"github-hosted"]) return 2;
        output = @(argv[1]);
        if (strcmp(argv[2], "--inventory") == 0) {
            save(@"after.json", topology());
            return 0;
        }
        return runProbe(@(argv[2]));
    }
}
