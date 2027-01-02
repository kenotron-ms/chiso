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
        save(@"selected.json", @{@"display":@(target), @"virtual":@(virtualDisplay != nil), @"topology":topology()});
        CVDisplayLinkRef link = NULL;
        CVReturn linkResult = CVDisplayLinkCreateWithCGDisplay(target, &link);
        if (linkResult == kCVReturnSuccess) {
            linkResult = CVDisplayLinkSetOutputCallback(link, recordTick, NULL);
            if (linkResult == kCVReturnSuccess) linkResult = CVDisplayLinkStart(link);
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
