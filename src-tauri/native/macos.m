#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <Vision/Vision.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ApplicationServices/ApplicationServices.h>
#import <mach/mach_time.h>
#import <objc/runtime.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#import <Carbon/Carbon.h>

int preelock_accessibility_status(void);

static void onMain(dispatch_block_t work) {
    if ([NSThread isMainThread]) {
        work();
    } else if (NSApp != nil && [NSApp isRunning]) {
        dispatch_sync(dispatch_get_main_queue(), work);
    } else {
        work();
    }
}

// MARK: - Application lifecycle identity
//
// One bundle, several process modes (GUI, --background, --attention).
// LaunchServices identifies an application by bundle id, so exactly ONE
// process — the GUI — may ever own the com.preelock.desktop application
// identity. The background engine still uses native foreground sampling and
// enforcement APIs, none of which need an application identity.
// Headless launch/recovery paths use LaunchServices through /usr/bin/open.
//
// WHY THIS IS A HARD RULE (measured on macOS with `lsappinfo list`):
//   * A bundled process that uses only NSWorkspace, UNUserNotificationCenter,
//     AVFoundation, Vision, Accessibility and Apple Events gets NO
//     LaunchServices identity at all.
//   * Adding a single [NSApplication sharedApplication] (or the deprecated
//     TransformProcessType, which is itself a LaunchServices call) instantly
//     registers `bundleID="com.preelock.desktop" fileType="APPL"` — a second
//     "Preelock" application beside the GUI.
//   * That second identity is the whole duplicate-icon / stuck-app defect:
//     after a Force Quit of the GUI, LaunchServices keeps the *engine's*
//     record as the bundle's running instance and marks it "(in front)", so
//     every `open -a` / `open -b` / Dock click / notification activation of
//     com.preelock.desktop fails with -600 (procNotFound) permanently. The
//     supervisor then needs `open -n`, which adds yet another identity, and
//     the surviving one has no window and no quit handler: an icon that
//     cannot be clicked and cannot be quit.
//
// `vyHeadlessMode` is set by the headless entry point so the identity guard
// below can report a violation instead of letting it silently reappear.
static volatile BOOL vyHeadlessMode = NO;
/// 1 when this headless process has created an application identity (an
/// NSApplication), which must never happen. 0 when clean, and -1 when this is
/// not a headless process at all (the GUI legitimately owns the identity).
int preelock_headless_identity_violation(void) {
    if (!vyHeadlessMode) return -1;
    return NSApp != nil ? 1 : 0;
}
/// The number of LaunchServices-visible application identities this process
/// contributes: 1 if an NSApplication exists, 0 if it does not. Used by the
/// native probe to assert the headless modes stay invisible to
/// LaunchServices while still using every native API they need.
int preelock_application_identity_count(void) {
    return NSApp != nil ? 1 : 0;
}
static NSString *vyBundleIdentifier(void) {
    return NSBundle.mainBundle.bundleIdentifier ?: @"";
}
static BOOL vyIsBundledApp(void) {
    return vyBundleIdentifier().length > 0 &&
        [NSBundle.mainBundle.bundleURL.pathExtension.lowercaseString isEqualToString:@"app"];
}
static NSString *vyDefaultBundleIdentifier(void) {
    return @"com.preelock.desktop";
}
static NSString *vyDataDirectory(void) {
    NSString *override = NSProcessInfo.processInfo.environment[@"PREELOCK_DATA_DIR"];
    if (override.length > 0) return override;
    NSString *ident = vyBundleIdentifier();
    if (ident.length == 0) ident = vyDefaultBundleIdentifier();
    return [NSString stringWithFormat:@"%@/Library/Application Support/%@", NSHomeDirectory(), ident];
}
// Lifecycle diagnostics: one prefixed line per event on stderr, which launchd
// captures for the background service
// (~/Library/Logs/com.preelock.background.stderr.log) and which the Rust
// logger also mirrors into ~/Library/Logs/Preelock/lifecycle.log. Never log
// notification titles/bodies or other user content here.
//
// The file mirror exists because a GUI started by LaunchServices has no
// stderr at all: every native lifecycle line — delegate installed, identity
// guard, notification presentation — used to vanish with it, which made "the
// notification never popped" impossible to answer (2026-11-29). Written
// append-only and best-effort; a failure here must never affect the caller.
static NSString *vyLifecycleLogPath(void) {
    NSString *override = NSProcessInfo.processInfo.environment[@"PREELOCK_LIFECYCLE_LOG"];
    if (override.length > 0) return override;
    return [NSString stringWithFormat:@"%@/Library/Logs/Preelock/lifecycle.log", NSHomeDirectory()];
}

static void vyLifecycleLog(NSString *format, ...) {
    va_list args;
    va_start(args, format);
    NSString *message = [[NSString alloc] initWithFormat:format arguments:args];
    va_end(args);
    NSLog(@"[preelock-lifecycle] %@", message);
    @autoreleasepool {
        static NSDateFormatter *stamp;
        static dispatch_once_t stampOnce;
        dispatch_once(&stampOnce, ^{
            stamp = [NSDateFormatter new];
            stamp.formatterBehavior = NSDateFormatterBehavior10_4;
            stamp.dateFormat = @"yyyy-MM-dd'T'HH:mm:ss'Z'";
            stamp.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:0];
        });
        const char *path = vyLifecycleLogPath().UTF8String;
        if (path == NULL) return;
        NSString *line = [NSString stringWithFormat:@"[%@] native[%d] %@\n",
                          [stamp stringFromDate:NSDate.date], getpid(), message];
        NSData *payload = [line dataUsingEncoding:NSUTF8StringEncoding];
        if (payload.length == 0) return;
        // O_APPEND makes the offset move and the write atomic against the other
        // Preelock processes that share this file (GUI, engine, CLI), which a
        // seek-then-write NSFileHandle does not.
        char directory[PATH_MAX];
        snprintf(directory, sizeof(directory), "%s", path);
        char *slash = strrchr(directory, '/');
        if (slash != NULL) {
            *slash = '\0';
            mkdir(directory, 0755);
        }
        int fd = open(path, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0644);
        if (fd < 0) return;
        (void)write(fd, payload.bytes, payload.length);
        close(fd);
    }
}
/// Called from the GUI-only AppKit entry points so that a future refactor
/// which reaches them from a headless mode is reported in the lifecycle log
/// instead of silently producing a second Dock identity.
static void vyWarnIfHeadlessIdentityLeaked(const char *where) {
    if (vyHeadlessMode && NSApp != nil) {
        vyLifecycleLog(@"event=identity_violation site=%s pid=%d note=\"a headless mode created an "
                       @"NSApplication; LaunchServices now sees a second "
                       @"com.preelock.desktop identity\"",
                       where, getpid());
    }
}
static char *json(id object) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
    return strdup([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding].UTF8String ?: "null");
}
static NSString *cleanDisplayName(NSString *raw) {
    if (![raw isKindOfClass:[NSString class]] || raw.length == 0) return @"";
    // Strip invisible Unicode directional marks (e.g. U+200E in WhatsApp's
    // CFBundleDisplayName) and surrounding whitespace so alphabetical sorting works.
    NSCharacterSet *invisible = [NSCharacterSet characterSetWithCharactersInString:@"\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069\uFEFF"];
    NSArray<NSString *> *parts = [raw componentsSeparatedByCharactersInSet:invisible];
    NSString *cleaned = [[parts componentsJoinedByString:@""] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if ([cleaned.lowercaseString hasSuffix:@".app"] && cleaned.length > 4) {
        cleaned = [cleaned substringToIndex:cleaned.length - 4];
    }
    return cleaned;
}
static NSString *displayNameForBundlePath(NSString *bundlePath, NSBundle *bundle) {
    if (bundlePath.length > 0) {
        NSString *finderName = cleanDisplayName([NSFileManager.defaultManager displayNameAtPath:bundlePath]);
        if (finderName.length > 0) return finderName;
    }
    if (bundle) {
        NSArray<id> *candidates = @[
            bundle.localizedInfoDictionary[@"CFBundleDisplayName"] ?: @"",
            bundle.infoDictionary[@"CFBundleDisplayName"] ?: @"",
            bundle.localizedInfoDictionary[@"CFBundleName"] ?: @"",
            bundle.infoDictionary[@"CFBundleName"] ?: @"",
        ];
        for (id item in candidates) {
            if ([item isKindOfClass:[NSString class]]) {
                NSString *cleaned = cleanDisplayName((NSString *)item);
                if (cleaned.length > 0) return cleaned;
            }
        }
    }
    if (bundlePath.length > 0) {
        return cleanDisplayName(bundlePath.lastPathComponent);
    }
    return @"";
}
static NSString *displayNameForApp(NSRunningApplication *app) {
    if (app.bundleURL.path.length > 0) {
        NSBundle *bundle = [NSBundle bundleWithURL:app.bundleURL];
        NSString *name = displayNameForBundlePath(app.bundleURL.path, bundle);
        if (name.length > 0) return name;
    }
    NSString *localized = cleanDisplayName(app.localizedName);
    if (localized.length > 0) return localized;
    return app.bundleIdentifier ?: @"";
}
static NSString *executablePathForApp(NSRunningApplication *app) {
    return app.executableURL.path ?: @"";
}
static BOOL isNonAppBundleOrPath(NSString *bundleId, NSString *path) {
    NSString *lowerId = (bundleId ?: @"").lowercaseString;
    NSString *lowerPath = (path ?: @"").lowercaseString;
    static NSSet<NSString *> *excludedIds;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        excludedIds = [NSSet setWithArray:@[
            @"com.apple.loginwindow",
            @"com.apple.spotlight",
            @"com.apple.notificationcenterui",
            @"com.apple.usernotificationcenter",
            @"com.apple.unmountassistantagent",
            @"com.apple.securityagent",
            @"com.apple.localauthentication.uiagent",
            @"com.apple.coreservices.uiagent",
            @"com.apple.controlcenter",
            @"com.apple.systemuiserver",
            @"com.apple.dock",
            @"com.apple.windowmanager",
            @"com.apple.siri",
            @"com.apple.siri.launcher",
            @"com.apple.screensaver.engine",
            @"com.apple.airplayuiagent",
            @"com.apple.wifi.wifiagent",
            @"com.apple.textinputmenuagent",
            @"com.apple.textinputswitcher",
            @"com.apple.accessibilityuiserver",
            @"com.apple.wallpaper.agent",
            @"com.apple.corelocationagent",
            @"com.apple.softwareupdatenotificationmanager",
            @"com.apple.keychain-circle-notification",
            @"com.apple.storeuid",
            @"com.apple.powerchime",
            @"com.apple.apps.launcher",
            @"com.apple.exposelauncher",
        ]];
    });
    if ([excludedIds containsObject:lowerId]) return YES;
    if ([lowerPath hasSuffix:@".xpc"] || [lowerPath hasSuffix:@".appex"] ||
        [lowerPath hasSuffix:@".framework"] || [lowerPath hasSuffix:@".bundle"]) {
        return YES;
    }
    if ([lowerPath containsString:@"/contents/helpers/"] ||
        [lowerPath containsString:@"/contents/frameworks/"] ||
        [lowerPath containsString:@"/contents/plugins/"] ||
        [lowerPath containsString:@"/contents/xpcservices/"] ||
        [lowerPath containsString:@"/contents/library/"]) {
        return YES;
    }
    if ([lowerPath hasPrefix:@"/usr/"] || [lowerPath hasPrefix:@"/bin/"] || [lowerPath hasPrefix:@"/sbin/"]) {
        return YES;
    }
    // /System/Library/* houses Spotlight, NotificationCenter, loginwindow,
    // UnmountAssistantAgent, Dock, ControlCenter, etc. Only Finder is a real user app.
    if ([lowerPath hasPrefix:@"/system/library/"] && ![lowerId isEqualToString:@"com.apple.finder"]) {
        return YES;
    }
    if ([lowerPath containsString:@"/library/application support/"]) {
        return YES;
    }
    return NO;
}
static BOOL isNonAppMacProcess(NSRunningApplication *app) {
    if (!app) return YES;
    if (app.activationPolicy == NSApplicationActivationPolicyProhibited) return YES;
    NSString *bundleId = app.bundleIdentifier ?: @"";
    NSString *path = app.bundleURL.path ?: executablePathForApp(app);
    if (isNonAppBundleOrPath(bundleId, path)) return YES;
    if (app.activationPolicy != NSApplicationActivationPolicyRegular) {
        if ([bundleId.lowercaseString hasPrefix:@"com.apple."]) return YES;
        NSString *userAppsPrefix = [NSHomeDirectory() stringByAppendingString:@"/Applications/"];
        BOOL inAppsFolder = [path hasPrefix:@"/Applications/"] ||
                            [path hasPrefix:@"/System/Applications/"] ||
                            [path hasPrefix:userAppsPrefix];
        if (!inAppsFolder) return YES;
    }
    return NO;
}
// Step 4: title of the frontmost app's window, via
// CGWindowListCopyWindowInfo. The on-screen list is front-to-back, so
// the first non-empty title owned by this pid is the front window's.
// Returns @"" when the app has no titled window (e.g. a menu-bar-only
// moment). The string is copied before releasing the window list.
static NSString *frontmostWindowTitle(pid_t pid) {
    CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID);
    if (!list) return @"";
    NSString *title = @"";
    CFIndex count = CFArrayGetCount(list);
    for (CFIndex i = 0; i < count; i++) {
        CFDictionaryRef win = (CFDictionaryRef)CFArrayGetValueAtIndex(list, i);
        CFNumberRef owner = (CFNumberRef)CFDictionaryGetValue(win, kCGWindowOwnerPID);
        int64_t ownerPid = 0;
        if (!owner || !CFNumberGetValue(owner, kCFNumberSInt64Type, &ownerPid) || ownerPid != pid) continue;
        CFStringRef name = (CFStringRef)CFDictionaryGetValue(win, kCGWindowName);
        if (name && CFStringGetLength(name) > 0) { title = [(__bridge NSString *)name copy]; break; }
    }
    CFRelease(list);
    return title;
}
char *preelock_apps(void) {
    @autoreleasepool {
        __block char *result;
        onMain(^{
            NSMutableArray *apps = [NSMutableArray array];
            for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
                if (app.activationPolicy != NSApplicationActivationPolicyRegular) continue;
                if (isNonAppMacProcess(app)) continue;
                // Step 4: processes without a bundle id (raw executables,
                // dev binaries) are identified by their executable path,
                // so they can be picked and matched by path/folder rules.
                NSString *exe = executablePathForApp(app);
                NSString *ident = app.bundleIdentifier.length ? app.bundleIdentifier : exe;
                if (ident.length == 0) continue;
                NSString *name = displayNameForApp(app);
                if (name.length == 0) name = cleanDisplayName([exe lastPathComponent]);
                [apps addObject:@{@"id":ident, @"name":name ?: @""}];
            }
            result = json(apps);
        });
        return result;
    }
}
static BOOL isUtilityOrHelperApp(NSString *ident, NSString *name, NSString *resolvedPath) {
    NSString *lowerId = (ident ?: @"").lowercaseString;
    NSString *lowerName = (name ?: @"").lowercaseString;
    NSString *lowerResolved = (resolvedPath ?: @"").lowercaseString;
    // Skip symlinks in /Applications that point into CLI/dev toolchains
    // (e.g. /opt/anaconda3), while keeping Cryptex-backed system apps (e.g. Safari).
    if ([lowerResolved hasPrefix:@"/opt/"] ||
        [lowerResolved containsString:@"/anaconda"] ||
        [lowerResolved containsString:@"/miniconda"]) {
        return YES;
    }
    if ([lowerId hasPrefix:@"org.python."] || [lowerId hasPrefix:@"com.anaconda."]) return YES;
    for (NSString *word in @[@"uninstall", @"control panels setup", @"utility", @"speed test", @"remote monitor", @"proxy generator"]) {
        if ([lowerName containsString:word]) return YES;
    }
    return NO;
}
static void scanInstalledAppsInDir(NSString *dir, int maxDepth, int depth, BOOL isSystemRoot, NSMutableDictionary<NSString *, NSDictionary *> *byLowerId) {
    if (depth > maxDepth) return;
    NSFileManager *fm = NSFileManager.defaultManager;
    NSArray<NSString *> *items = [fm contentsOfDirectoryAtPath:dir error:nil];
    if (!items) return;
    for (NSString *item in items) {
        if ([item hasPrefix:@"."]) continue;
        NSString *fullPath = [dir stringByAppendingPathComponent:item];
        if ([item.lowercaseString hasSuffix:@".app"]) {
            NSString *resolvedPath = [fullPath stringByResolvingSymlinksInPath] ?: fullPath;
            NSBundle *bundle = [NSBundle bundleWithPath:resolvedPath] ?: [NSBundle bundleWithPath:fullPath];
            NSString *ident = bundle.bundleIdentifier ?: @"";
            if (ident.length == 0) continue;
            NSDictionary *info = bundle.infoDictionary ?: @{};
            if ([info[@"LSBackgroundOnly"] boolValue]) continue;
            if (isSystemRoot && [info[@"LSUIElement"] boolValue]) continue;
            if (isNonAppBundleOrPath(ident, resolvedPath) || isNonAppBundleOrPath(ident, fullPath)) continue;
            NSString *name = displayNameForBundlePath(fullPath, bundle);
            if (name.length == 0) name = displayNameForBundlePath(resolvedPath, bundle);
            if (name.length == 0) continue;
            if (isUtilityOrHelperApp(ident, name, resolvedPath)) continue;
            NSString *key = ident.lowercaseString;
            if (!byLowerId[key]) {
                byLowerId[key] = @{@"id": ident, @"name": name};
            }
            continue;
        }
        // Never descend into Utilities or Python toolchain folders.
        NSString *lowerItem = item.lowercaseString;
        if ([lowerItem isEqualToString:@"utilities"] || [lowerItem hasPrefix:@"python "] || [lowerItem isEqualToString:@"blackmagic raw"]) {
            continue;
        }
        BOOL isDir = NO;
        if ([fm fileExistsAtPath:fullPath isDirectory:&isDir] && isDir) {
            scanInstalledAppsInDir(fullPath, maxDepth, depth + 1, isSystemRoot, byLowerId);
        }
    }
}
char *preelock_installed_apps(void) {
    @autoreleasepool {
        NSMutableDictionary<NSString *, NSDictionary *> *byLowerId = [NSMutableDictionary dictionary];
        scanInstalledAppsInDir(@"/Applications", 1, 0, NO, byLowerId);
        scanInstalledAppsInDir([NSHomeDirectory() stringByAppendingPathComponent:@"Applications"], 2, 0, NO, byLowerId);
        // Only direct top-level /System/Applications (excludes /System/Applications/Utilities).
        scanInstalledAppsInDir(@"/System/Applications", 0, 0, YES, byLowerId);
        onMain(^{
            for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
                if (app.activationPolicy != NSApplicationActivationPolicyRegular) continue;
                if (isNonAppMacProcess(app)) continue;
                NSString *exe = executablePathForApp(app);
                NSString *ident = app.bundleIdentifier.length ? app.bundleIdentifier : exe;
                if (ident.length == 0) continue;
                NSString *key = ident.lowercaseString;
                if (byLowerId[key]) continue;
                NSString *name = displayNameForApp(app);
                if (name.length == 0) name = cleanDisplayName([exe lastPathComponent]);
                if (name.length == 0) continue;
                NSString *bundlePath = app.bundleURL.path ?: exe;
                if (isUtilityOrHelperApp(ident, name, bundlePath)) continue;
                byLowerId[key] = @{@"id": ident, @"name": name};
            }
        });
        NSArray<NSDictionary *> *sorted = [byLowerId.allValues sortedArrayUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
            NSComparisonResult cmp = [a[@"name"] localizedCaseInsensitiveCompare:b[@"name"]];
            if (cmp != NSOrderedSame) return cmp;
            return [a[@"id"] caseInsensitiveCompare:b[@"id"]];
        }];
        return json(sorted);
    }
}
char *preelock_sample(void) {
    @autoreleasepool {
        __block char *result;
        onMain(^{
            NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
            NSString *exe = executablePathForApp(app);
            NSString *bundlePath = app.bundleURL.path ?: @"";
            // Step 4: path is the bundle path for .app processes, the
            // executable path otherwise; id falls back to the
            // executable path for bundle-less processes (step 4.4), so
            // path/folder rules and explicit path entries can match
            // them. Title is the frontmost window's title (step 4.2).
            NSString *ident = app.bundleIdentifier.length ? app.bundleIdentifier : exe;
            NSString *path = bundlePath.length ? bundlePath : exe;
            boolean_t asleep = CGDisplayIsAsleep(CGMainDisplayID());
            NSDictionary *sessionDict = CFBridgingRelease(CGSessionCopyCurrentDictionary());
            BOOL locked = [sessionDict[@"CGSSessionScreenIsLocked"] boolValue];
            BOOL isLoginOrScreensaver = [ident isEqualToString:@"com.apple.loginwindow"] ||
                                        [ident isEqualToString:@"com.apple.ScreenSaver.Engine"];
            BOOL systemUi = isNonAppMacProcess(app);
            result = json(@{
                @"id": ident ?: @"",
                @"name":displayNameForApp(app) ?: @"",
                @"pid":@(app.processIdentifier),
                @"idle_ms":@((uint64_t)(CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateCombinedSessionState, kCGAnyInputEventType)*1000)),
                @"path":path ?: @"",
                @"title":frontmostWindowTitle(app.processIdentifier),
                @"display_asleep": (asleep != 0) ? (id)kCFBooleanTrue : (id)kCFBooleanFalse,
                @"screen_locked": (locked != 0 || isLoginOrScreensaver) ? (id)kCFBooleanTrue : (id)kCFBooleanFalse,
                @"system_ui": systemUi ? (id)kCFBooleanTrue : (id)kCFBooleanFalse
            });
        });
        return result;
    }
}
int preelock_hide(int pid) {
    __block BOOL result = NO;
    onMain(^{ NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid]; if (app.activationPolicy == NSApplicationActivationPolicyRegular) result = [app hide]; });
    return result;
}
// ---- Native website identification (no browser extension) ----
// Reads only the front window's page URL: the first AXWebArea's AXURL
// (Chromium browsers and Safari expose the main frame there), or the
// address bar's value when the page has not exposed a web area yet.
// Page contents, window titles, form values and passwords are never read
// or returned; the Rust side validates what it gets and keeps only the
// hostname.
static BOOL axContainerRole(NSString *role) {
    static NSSet<NSString *> *roles;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        roles = [NSSet setWithArray:@[@"AXWindow", @"AXGroup", @"AXSplitGroup", @"AXScrollArea",
                                      @"AXTabGroup", @"AXLayoutArea", @"AXLayoutItem", @"AXToolbar",
                                      @"AXWebArea", @"AXUnknown"]];
    });
    return [roles containsObject:role];
}
static NSString *axStringAttr(AXUIElementRef element, CFStringRef attribute) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(element, attribute, &value) != kAXErrorSuccess || !value) return @"";
    NSString *result = @"";
    if (CFGetTypeID(value) == CFStringGetTypeID()) {
        result = [(__bridge NSString *)value copy];
    } else if (CFGetTypeID(value) == CFURLGetTypeID()) {
        result = [(__bridge NSURL *)value absoluteString] ?: @"";
    }
    CFRelease(value);
    return result;
}
// Depth- and node-bounded: a pathological accessibility tree can never
// stall the sampler, and containers only are descended into.
static NSString *axURLFromWebArea(AXUIElementRef element, int depth, int *budget) {
    if (depth > 24 || *budget <= 0) return @"";
    (*budget)--;
    NSString *role = axStringAttr(element, kAXRoleAttribute);
    if ([role isEqualToString:@"AXWebArea"]) {
        NSString *url = axStringAttr(element, kAXURLAttribute);
        if (url.length) return url;
    }
    if (depth > 0 && !axContainerRole(role)) return @"";
    CFTypeRef raw = NULL;
    if (AXUIElementCopyAttributeValue(element, kAXChildrenAttribute, &raw) != kAXErrorSuccess || !raw) return @"";
    NSString *found = @"";
    if (CFGetTypeID(raw) == CFArrayGetTypeID()) {
        CFArrayRef children = (CFArrayRef)raw;
        for (CFIndex i = 0; i < CFArrayGetCount(children) && *budget > 0; i++) {
            AXUIElementRef child = (AXUIElementRef)CFArrayGetValueAtIndex(children, i);
            if (!child || CFGetTypeID(child) != AXUIElementGetTypeID()) continue;
            found = axURLFromWebArea(child, depth + 1, budget);
            if (found.length) break;
        }
    }
    CFRelease(raw);
    return found;
}
// True only for text that looks like a web address, so a dotted version
// number (3.14) or a search query typed into the bar is never offered.
static BOOL looksLikeAddress(NSString *value) {
    if (value.length == 0 || value.length > 2048) return NO;
    if ([value containsString:@"://"]) return YES;
    NSRange cut = [value rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"/?#"]];
    NSString *host = cut.location == NSNotFound ? value : [value substringToIndex:cut.location];
    NSRange colon = [host rangeOfString:@":"];
    if (colon.location != NSNotFound) host = [host substringToIndex:colon.location];
    NSArray<NSString *> *labels = [host componentsSeparatedByString:@"."];
    if (labels.count < 2) return NO;
    NSString *tld = labels.lastObject;
    if (tld.length < 2 || host.length <= tld.length + 1) return NO;
    for (NSUInteger i = 0; i < tld.length; i++) {
        unichar c = [tld characterAtIndex:i];
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'))) return NO;
    }
    return YES;
}
// Headless entry point (`--background`, `--attention`).
//
// It deliberately does NOTHING. The old implementation called
// TransformProcessType and [NSApplication sharedApplication] to "hide" the
// process; both check the process in with LaunchServices as an application
// and created the second com.preelock.desktop identity described above. A
// process that never creates an NSApplication is already invisible to the
// Dock, Cmd-Tab, the Force Quit list and LaunchServices' per-bundle-id
// instance resolution, while still being able to use NSWorkspace,
// UNUserNotificationCenter, AVFoundation/Vision, Accessibility and Apple
// Events — every native API the engine needs (verified with the native
// probe, `npm run native:probe`).
//
// Do not "restore" an activation-policy call here. There is no policy to set:
// activation policies only exist for processes that have an application
// identity, and this process must not have one.
void preelock_init_background_daemon(void) {
    @autoreleasepool {
        vyHeadlessMode = YES;
        vyLifecycleLog(@"event=headless_identity mode_clean=%d pid=%d",
                       preelock_headless_identity_violation() == 0 ? 1 : 0, getpid());
    }
}
void preelock_redirect_safari_blocked(void) {
    // No-op: Do not close Safari tabs or terminate browser processes.
    // Safari does not have an extension capable of in-tab redirection;
    // native code must not destroy user tabs or close windows as a fallback.
}
void preelock_redirect_browser_blocked(const char *appName, int pid) {
    (void)appName;
    (void)pid;
    // No-op: The browser extension handles in-tab redirection for Chromium browsers.
    // Native code must never send Cmd+W, close tabs, or hide windows for website blocks.
}
static NSString *axAddressBar(AXUIElementRef element, int depth, int *budget) {
    if (depth > 12 || *budget <= 0) return @"";
    (*budget)--;
    NSString *role = axStringAttr(element, kAXRoleAttribute);
    if ([role isEqualToString:@"AXTextField"] || [role isEqualToString:@"AXComboBox"]) {
        CFTypeRef focused = NULL;
        if (AXUIElementCopyAttributeValue(element, kAXFocusedAttribute, &focused) == kAXErrorSuccess && focused) {
            BOOL isFocused = (focused == kCFBooleanTrue);
            CFRelease(focused);
            if (isFocused) return @"";
        }
        NSString *value = axStringAttr(element, kAXValueAttribute);
        if (looksLikeAddress(value)) return value;
    }
    CFTypeRef raw = NULL;
    if (AXUIElementCopyAttributeValue(element, kAXChildrenAttribute, &raw) != kAXErrorSuccess || !raw) return @"";
    NSString *found = @"";
    if (CFGetTypeID(raw) == CFArrayGetTypeID()) {
        CFArrayRef children = (CFArrayRef)raw;
        for (CFIndex i = 0; i < CFArrayGetCount(children) && *budget > 0; i++) {
            AXUIElementRef child = (AXUIElementRef)CFArrayGetValueAtIndex(children, i);
            if (!child || CFGetTypeID(child) != AXUIElementGetTypeID()) continue;
            found = axAddressBar(child, depth + 1, budget);
            if (found.length) break;
        }
    }
    CFRelease(raw);
    return found;
}
static BOOL axIsInsideWebArea(AXUIElementRef element) {
    if (element == NULL) return NO;
    AXUIElementRef current = element;
    CFRetain(current);
    for (int depth = 0; depth < 24; depth++) {
        NSString *role = axStringAttr(current, kAXRoleAttribute);
        if ([role isEqualToString:@"AXWebArea"]) {
            CFRelease(current);
            return YES;
        }
        CFTypeRef parent = NULL;
        if (AXUIElementCopyAttributeValue(current, kAXParentAttribute, &parent) != kAXErrorSuccess || !parent) {
            break;
        }
        CFRelease(current);
        if (CFGetTypeID(parent) != AXUIElementGetTypeID()) {
            CFRelease(parent);
            return NO;
        }
        current = (AXUIElementRef)parent;
    }
    CFRelease(current);
    return NO;
}
char *preelock_web_sample(void) {
    @autoreleasepool {
        __block pid_t pid = 0;
        onMain(^{
            NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
            if (app) {
                pid = app.processIdentifier;
            }
        });
        if (pid <= 0) return strdup("{\"url\":\"\",\"status\":\"no_url\"}");

        if (preelock_accessibility_status() != 1) {
            return strdup("{\"url\":\"\",\"status\":\"permission_required\"}");
        }

        // The Accessibility query runs off the main thread: it can block
        // while the browser builds its tree, and Preelock's UI must not.
        AXUIElementRef application = AXUIElementCreateApplication(pid);
        if (!application) return strdup("{\"url\":\"\",\"status\":\"no_url\"}");
        NSString *url = @"";
        CFTypeRef window = NULL;
        if (AXUIElementCopyAttributeValue(application, kAXFocusedWindowAttribute, &window) == kAXErrorSuccess && window) {
            int budget = 2000;
            url = axURLFromWebArea((AXUIElementRef)window, 0, &budget);
            NSString *lower = url.lowercaseString;
            BOOL hasWebUrl = [lower hasPrefix:@"http://"] || [lower hasPrefix:@"https://"];
            if (!hasWebUrl) {
                // IMPORTANT: Never sample the address bar if keyboard focus is in
                // the browser's address bar / chrome input. When typing, autocomplete
                // suggestions and search history appear before navigation is committed.
                // However, when /etc/hosts or the DNS proxy cuts a blocked site's
                // connection, AXWebArea shows chrome-error://chromewebdata/ while the
                // address bar holds the blocked domain.
                BOOL editingAddress = NO;
                CFTypeRef focusedEl = NULL;
                if (AXUIElementCopyAttributeValue(application, kAXFocusedUIElementAttribute, &focusedEl) == kAXErrorSuccess && focusedEl) {
                    NSString *role = axStringAttr((AXUIElementRef)focusedEl, kAXRoleAttribute);
                    if (([role isEqualToString:@"AXTextField"] || [role isEqualToString:@"AXComboBox"]) &&
                        !axIsInsideWebArea((AXUIElementRef)focusedEl)) {
                        editingAddress = YES;
                    }
                    CFRelease(focusedEl);
                }
                if (!editingAddress) {
                    int barBudget = 400;
                    NSString *barUrl = axAddressBar((AXUIElementRef)window, 0, &barBudget);
                    if (barUrl.length > 0) {
                        url = barUrl;
                    }
                }
            }
            CFRelease(window);
        }
        CFRelease(application);
        return json(@{@"url": url ?: @"", @"status": @"ok"});
    }
}
// MARK: - Native blocked-tab takeover (no browser extension required)
//
// The extension is the normal in-tab enforcement, but a block must also hold
// with no extension installed. If the Apple Events sweep could not replace
// the tab (no Automation consent, or a browser that refuses scripting) the
// page is left running or shows an error page — a YouTube tab keeps playing
// from its service-worker shell while /etc/hosts and the packet filter cut
// its network. Instead of closing the tab, navigate that frontmost tab
// in-place to Preelock's local /blocked page using Accessibility + Cmd+L, and
// only when all of the following hold: Preelock has Accessibility trust, the
// browser is the frontmost app, the focused page really is the blocked host,
// and the keyboard focus is not in browser chrome (e.g. typing in the
// address bar). Nothing touches the user's clipboard.
static BOOL hostMatchesBlocked(NSString *url, NSString *blocked) {
    if (url.length == 0 || blocked.length == 0) return NO;
    NSString *trimmed = [url stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (trimmed.length == 0) return NO;
    NSString *candidate = [trimmed containsString:@"://"] ? trimmed : [@"https://" stringByAppendingString:trimmed];
    NSURL *parsed = [NSURL URLWithString:candidate];
    NSString *scheme = parsed.scheme.lowercaseString;
    if (!([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"])) return NO;
    NSString *host = parsed.host.lowercaseString;
    if ([host hasSuffix:@"."]) host = [host substringToIndex:host.length - 1];
    NSString *bare = blocked.lowercaseString;
    if ([bare hasSuffix:@"."]) bare = [bare substringToIndex:bare.length - 1];
    if (host.length == 0 || bare.length == 0) return NO;
    return [host isEqualToString:bare] || [host hasSuffix:[@"." stringByAppendingString:bare]];
}
static BOOL isFrontmostBundle(NSString *wantedLower) {
    __block NSString *frontId = @"";
    onMain(^{
        NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
        if (app != nil) {
            frontId = app.bundleIdentifier ?: @"";
        }
    });
    return wantedLower.length == 0 || [frontId.lowercaseString isEqualToString:wantedLower];
}
static void postKey(CGEventSourceRef source, CGKeyCode keyCode, CGEventFlags flags) {
    CGEventRef down = CGEventCreateKeyboardEvent(source, keyCode, true);
    CGEventRef up = CGEventCreateKeyboardEvent(source, keyCode, false);
    if (down != NULL) {
        CGEventSetFlags(down, flags);
        CGEventPost(kCGHIDEventTap, down);
        CFRelease(down);
    }
    if (up != NULL) {
        CGEventSetFlags(up, flags);
        CGEventPost(kCGHIDEventTap, up);
        CFRelease(up);
    }
}
static void postUnicodeString(CGEventSourceRef source, NSString *text) {
    NSUInteger len = text.length;
    NSUInteger offset = 0;
    const NSUInteger chunkLimit = 16;
    UniChar buf[16];
    while (offset < len) {
        NSUInteger chunk = len - offset;
        if (chunk > chunkLimit) chunk = chunkLimit;
        [text getCharacters:buf range:NSMakeRange(offset, chunk)];
        CGEventRef down = CGEventCreateKeyboardEvent(source, 0, true);
        CGEventRef up = CGEventCreateKeyboardEvent(source, 0, false);
        if (down != NULL) {
            CGEventSetFlags(down, 0);
            CGEventKeyboardSetUnicodeString(down, (UniCharCount)chunk, buf);
            CGEventPost(kCGHIDEventTap, down);
            CFRelease(down);
        }
        if (up != NULL) {
            CGEventSetFlags(up, 0);
            CGEventKeyboardSetUnicodeString(up, (UniCharCount)chunk, buf);
            CGEventPost(kCGHIDEventTap, up);
            CFRelease(up);
        }
        offset += chunk;
        if (offset < len) {
            usleep(2000);
        }
    }
}
// Returns 1 when the tab was redirected, else why not: 2 no Accessibility trust,
// 3 the browser is not frontmost, 4 the user is typing in browser chrome,
// 5 the focused page is not the blocked host, 6 address bar did not focus.
int preelock_redirect_blocked_tab(const char *blockedHost, const char *bundleId, const char *redirectUrl) {
    if (blockedHost == NULL || bundleId == NULL || redirectUrl == NULL || redirectUrl[0] == '\0') return 0;
    if (!AXIsProcessTrusted()) return 2;
    NSString *blocked = [NSString stringWithUTF8String:blockedHost];
    NSString *wanted = [NSString stringWithUTF8String:bundleId].lowercaseString;
    NSString *target = [NSString stringWithUTF8String:redirectUrl];
    if (blocked.length == 0 || target.length == 0) return 0;
    __block pid_t pid = 0;
    __block NSString *frontId = @"";
    onMain(^{
        NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
        if (app != nil) {
            pid = app.processIdentifier;
            frontId = app.bundleIdentifier ?: @"";
        }
    });
    if (pid <= 0) return 3;
    // Never act on a browser that is not the one in front: the sampler that
    // asked for this redirect may be a tick behind.
    if (wanted.length > 0 && ![frontId.lowercaseString isEqualToString:wanted]) return 3;
    AXUIElementRef application = AXUIElementCreateApplication(pid);
    if (application == NULL) return 3;
    CFTypeRef focusedElement = NULL;
    if (AXUIElementCopyAttributeValue(application, kAXFocusedUIElementAttribute, &focusedElement) == kAXErrorSuccess && focusedElement) {
        NSString *role = axStringAttr((AXUIElementRef)focusedElement, kAXRoleAttribute);
        BOOL isText = [role isEqualToString:@"AXTextField"] || [role isEqualToString:@"AXComboBox"] ||
            [role isEqualToString:@"AXTextArea"];
        BOOL editingChrome = isText && !axIsInsideWebArea((AXUIElementRef)focusedElement);
        CFRelease(focusedElement);
        if (editingChrome) {
            CFRelease(application);
            return 4;
        }
    }
    int reason = 5;
    BOOL matched = NO;
    CFTypeRef window = NULL;
    if (AXUIElementCopyAttributeValue(application, kAXFocusedWindowAttribute, &window) == kAXErrorSuccess && window) {
        int budget = 600;
        NSString *current = axURLFromWebArea((AXUIElementRef)window, 0, &budget);
        NSString *lower = current.lowercaseString;
        if (![lower hasPrefix:@"http://"] && ![lower hasPrefix:@"https://"]) {
            int barBudget = 400;
            NSString *barUrl = axAddressBar((AXUIElementRef)window, 0, &barBudget);
            if (barUrl.length > 0) {
                current = barUrl;
            }
        }
        matched = hostMatchesBlocked(current, blocked);
        CFRelease(window);
    }
    if (!matched) {
        CFRelease(application);
        return reason;
    }

    CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStatePrivate);
    postKey(source, (CGKeyCode)kVK_ANSI_L, kCGEventFlagMaskCommand);
    BOOL addressBarFocused = NO;
    for (int attempt = 0; attempt < 6; attempt++) {
        usleep(25000);
        if (!isFrontmostBundle(wanted)) {
            if (source) CFRelease(source);
            CFRelease(application);
            return 3;
        }
        CFTypeRef foc = NULL;
        if (AXUIElementCopyAttributeValue(application, kAXFocusedUIElementAttribute, &foc) == kAXErrorSuccess && foc) {
            NSString *role = axStringAttr((AXUIElementRef)foc, kAXRoleAttribute);
            BOOL isBar = ([role isEqualToString:@"AXTextField"] || [role isEqualToString:@"AXComboBox"]) &&
                !axIsInsideWebArea((AXUIElementRef)foc);
            CFRelease(foc);
            if (isBar) {
                addressBarFocused = YES;
                break;
            }
        }
    }
    if (!addressBarFocused) {
        if (source) CFRelease(source);
        CFRelease(application);
        return 6;
    }
    postKey(source, (CGKeyCode)kVK_ANSI_A, kCGEventFlagMaskCommand);
    usleep(5000);
    postKey(source, (CGKeyCode)kVK_Delete, 0);
    usleep(5000);
    postUnicodeString(source, target);
    usleep(20000);
    if (!isFrontmostBundle(wanted)) {
        if (source) CFRelease(source);
        CFRelease(application);
        return 3;
    }
    CFTypeRef focCheck = NULL;
    BOOL stillBar = NO;
    if (AXUIElementCopyAttributeValue(application, kAXFocusedUIElementAttribute, &focCheck) == kAXErrorSuccess && focCheck) {
        NSString *role = axStringAttr((AXUIElementRef)focCheck, kAXRoleAttribute);
        stillBar = ([role isEqualToString:@"AXTextField"] || [role isEqualToString:@"AXComboBox"]) &&
            !axIsInsideWebArea((AXUIElementRef)focCheck);
        CFRelease(focCheck);
    }
    if (!stillBar) {
        if (source) CFRelease(source);
        CFRelease(application);
        return 6;
    }
    postKey(source, (CGKeyCode)kVK_Return, 0);
    if (source) CFRelease(source);
    CFRelease(application);
    return 1;
}

// Authoritative, un-cached query of macOS Accessibility trust state from WindowServer / TCC daemon.
// Passing kAXTrustedCheckOptionPrompt: @NO bypasses HIServices stale process-local caching without showing any prompt.
int preelock_accessibility_status(void) {
    NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @NO};
    Boolean trusted = AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
    return trusted ? 1 : 0;
}
int preelock_web_permission(void) { return preelock_accessibility_status(); }
// macOS gates Apple Events (the only way Preelock can replace an
// already-open blocked tab) behind the Automation privacy setting. The
// status is per (Preelock, target browser) pair: noErr when allowed,
// errAEEventNotPermitted (-1743) when the user said no, procNotFound
// (-600) when the browser is not running (not a denial). With
// askUserIfNeeded macOS shows the standard consent dialog once, which is
// the prompt Preelock never used to raise — the sweep then failed every
// second and a service-worker-cached page kept running.
int preelock_browser_automation(const char *bundleId, int askUserIfNeeded) {
    if (bundleId == NULL || bundleId[0] == '\0') return -50;
    AEAddressDesc target;
    memset(&target, 0, sizeof(target));
    if (AECreateDesc(typeApplicationBundleID, bundleId, (Size)strlen(bundleId), &target) != noErr) {
        return -50;
    }
    OSStatus status = AEDeterminePermissionToAutomateTarget(
        &target, typeWildCard, typeWildCard, askUserIfNeeded ? true : false);
    AEDisposeDesc(&target);
    return (int)status;
}
void preelock_web_request_permission(void) {
    onMain(^{
        if (preelock_accessibility_status() == 1) return;
        NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES};
        AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
    });
}
int preelock_camera_permission(void) { return (int)[AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo]; }
void preelock_request_camera(void) { [AVCaptureDevice requestAccessForMediaType:AVMediaTypeVideo completionHandler:^(BOOL granted) { (void)granted; }]; }

@interface VYCamera : NSObject <AVCaptureVideoDataOutputSampleBufferDelegate>
@property AVCaptureSession *session;
@property dispatch_queue_t queue;
@property NSString *status;
@property BOOL starting;
@property double lastFrame;
@property double lastSeen;
@end
@implementation VYCamera
- (instancetype)init { if ((self=[super init])) { _queue=dispatch_queue_create("com.preelock.camera", DISPATCH_QUEUE_SERIAL); _status=@"off"; } return self; }
- (void)captureOutput:(AVCaptureOutput *)output didOutputSampleBuffer:(CMSampleBufferRef)buffer fromConnection:(AVCaptureConnection *)connection {
    (void)output; (void)connection;
    @autoreleasepool {
        CVPixelBufferRef frame=CMSampleBufferGetImageBuffer(buffer);
        if (!frame) return;
        double now = NSProcessInfo.processInfo.systemUptime;
        @synchronized (self) {
            if (!self.session) return;
            if (self.lastFrame > 0 && now-self.lastFrame < 0.5) return;
            self.lastFrame=now;
        }
        VNImageRequestHandler *handler=[[VNImageRequestHandler alloc] initWithCVPixelBuffer:frame options:@{}];
        BOOL present=NO;
        BOOL anyOk=NO;
        // Primary check: face detection works reliably at desk/webcam distances,
        // close-up framing, and seated postures where torso-only detectors drop out.
        VNDetectFaceRectanglesRequest *faceRequest=[VNDetectFaceRectanglesRequest new];
        NSError *faceError=nil;
        if ([handler performRequests:@[faceRequest] error:&faceError]) {
            anyOk=YES;
            for (VNFaceObservation *face in faceRequest.results) {
                if (face.confidence >= 0.45f) { present=YES; break; }
            }
        }
        // Fallback: upper-body detection still catches a user looking down at notes
        // or turned briefly so their face is not squarely visible.
        if (!present) {
            VNDetectHumanRectanglesRequest *humanRequest=[VNDetectHumanRectanglesRequest new];
            humanRequest.upperBodyOnly=YES;
            NSError *humanError=nil;
            if ([handler performRequests:@[humanRequest] error:&humanError]) {
                anyOk=YES;
                for (VNHumanObservation *person in humanRequest.results) {
                    if (person.confidence >= 0.50f) { present=YES; break; }
                }
            }
        }
        @synchronized (self) {
            if (!self.session) return;
            if (!anyOk) { self.status=@"analysis_error"; return; }
            if (present) self.lastSeen=now;
            self.status=present ? @"person_detected" : (now-self.lastSeen >= 30 ? @"extended_absence" : @"person_not_detected");
        }
    }
}
@end
static VYCamera *camera;
static VYCamera *getCamera(void) { static dispatch_once_t once; dispatch_once(&once, ^{ camera=[VYCamera new]; }); return camera; }
int preelock_camera_start(void) {
    if (preelock_camera_permission()!=AVAuthorizationStatusAuthorized) return 0;
    VYCamera *c=getCamera();
    AVCaptureSession *stale=nil;
    @synchronized (c) {
        if (c.session && c.session.isRunning) return 1;
        stale=c.session;
        c.session=nil;
    }
    if (stale) [stale stopRunning];
    AVCaptureDevice *device=[AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeVideo];
    if (!device) {
        @synchronized (c) { c.status=@"no_camera"; }
        return 0;
    }
    NSError *error=nil;
    AVCaptureDeviceInput *input=[AVCaptureDeviceInput deviceInputWithDevice:device error:&error];
    AVCaptureSession *session=[AVCaptureSession new];
    if ([session canSetSessionPreset:AVCaptureSessionPreset640x480]) {
        session.sessionPreset=AVCaptureSessionPreset640x480;
    } else if ([session canSetSessionPreset:AVCaptureSessionPresetMedium]) {
        session.sessionPreset=AVCaptureSessionPresetMedium;
    }
    AVCaptureVideoDataOutput *output=[AVCaptureVideoDataOutput new];
    output.alwaysDiscardsLateVideoFrames=YES;
    if (!input || ![session canAddInput:input] || ![session canAddOutput:output]) {
        @synchronized (c) { c.status=@"camera_unavailable"; }
        return 0;
    }
    [session addInput:input];
    [session addOutput:output];
    [output setSampleBufferDelegate:c queue:c.queue];
    @synchronized (c) {
        c.lastSeen=NSProcessInfo.processInfo.systemUptime;
        c.lastFrame=0;
        c.status=@"starting";
        c.starting=YES;
        c.session=session;
    }
    [session startRunning];
    BOOL ok=session.isRunning;
    @synchronized (c) {
        c.starting=NO;
        if (!ok && c.session==session) {
            c.session=nil;
            c.status=@"camera_unavailable";
        }
    }
    return ok;
}
void preelock_camera_stop(void) {
    VYCamera *c=getCamera();
    AVCaptureSession *old=nil;
    @synchronized (c) {
        old=c.session;
        c.session=nil;
        c.starting=NO;
        c.status=@"off";
    }
    if (old) [old stopRunning];
}
char *preelock_camera_status(void) {
    VYCamera *c=getCamera();
    @synchronized (c) {
        NSString *status=c.status ?: @"off";
        if (c.session && !c.starting && !c.session.isRunning) status=@"camera_interrupted";
        else if (c.session && !c.starting && NSProcessInfo.processInfo.systemUptime-(c.lastFrame>0 ? c.lastFrame : c.lastSeen)>10) status=@"camera_stalled";
        return strdup(status.UTF8String);
    }
}
void preelock_free(char *data) { free(data); }

// Settings integrations. All panels and AppKit work stay on the main thread.
#import <UserNotifications/UserNotifications.h>
#import <ServiceManagement/ServiceManagement.h>
char *preelock_settings_info(void) {
    @autoreleasepool {
        // UNUserNotificationCenter crashes the process when there is no .app
        // bundle (dev mode) — check first and report unavailable instead.
        BOOL bundled = NSBundle.mainBundle.bundleIdentifier != nil &&
            [NSBundle.mainBundle.bundleURL.pathExtension.lowercaseString isEqualToString:@"app"];
        __block NSInteger auth = -1;
        if (bundled) {
            dispatch_semaphore_t wait = dispatch_semaphore_create(0);
            [UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                auth = settings.authorizationStatus; dispatch_semaphore_signal(wait);
            }];
            dispatch_semaphore_wait(wait, dispatch_time(DISPATCH_TIME_NOW, 3*NSEC_PER_SEC));
        }
        NSInteger login = -1;
        if (bundled) {
            if (@available(macOS 13.0, *)) login = SMAppService.mainAppService.status;
        }
        NSDateComponents *parts = [NSCalendar.currentCalendar components:(NSCalendarUnitYear|NSCalendarUnitMonth|NSCalendarUnitDay|NSCalendarUnitWeekday|NSCalendarUnitHour|NSCalendarUnitMinute) fromDate:NSDate.date];
        return json(@{
            @"notifications":@(auth),
            @"login":@(login),
            @"accessibility":@(preelock_accessibility_status()),
            @"day":@((parts.weekday+6)%7),
            @"date":[NSString stringWithFormat:@"%ld-%ld-%ld",(long)parts.year,(long)parts.month,(long)parts.day],
            @"time":[NSString stringWithFormat:@"%02ld:%02ld",(long)parts.hour,(long)parts.minute]
        });
    }
}
char *preelock_login(int enabled) {
    @autoreleasepool {
        __block NSString *message = @"";
        onMain(^{
            if (@available(macOS 13.0, *)) {
                // SMAppService needs a proper .app bundle. Registering the raw
                // dev binary makes macOS launch it via Terminal at login with
                // a white screen. Refuse to register in dev mode, but always
                // allow unregister so a bad registration can be cleaned up.
                BOOL bundled = NSBundle.mainBundle.bundleIdentifier != nil &&
                    [NSBundle.mainBundle.bundleURL.pathExtension.lowercaseString isEqualToString:@"app"];
                if (enabled && !bundled) {
                    message = @"Open at login is available in the installed app.";
                    return;
                }
                // A login item is registered by *bundle identifier* and the
                // system resolves it at launch. Registering a copy that is not
                // in an Applications folder (a build tree, a DMG mount, a
                // ~/Downloads extract) makes the next login start a second
                // com.preelock.desktop bundle beside the installed one: two
                // Dock icons, one of which loses the single-instance lock and
                // looks frozen. Only an installed bundle may register itself.
                NSString *bundlePath = NSBundle.mainBundle.bundleURL.path;
                NSString *userApplications =
                    [NSHomeDirectory() stringByAppendingString:@"/Applications/"];
                BOOL installed =
                    [bundlePath hasPrefix:@"/Applications/"] ||
                    [bundlePath hasPrefix:@"/System/Applications/"] ||
                    [bundlePath hasPrefix:userApplications];
                if (enabled && !installed) {
                    message = @"Open at login needs the copy of Preelock in your Applications "
                              @"folder. Move Preelock.app to Applications and open it from there.";
                    return;
                }
                NSError *error = nil;
                if (enabled) [SMAppService.mainAppService registerAndReturnError:&error];
                else [SMAppService.mainAppService unregisterAndReturnError:&error];
                if (error) message = error.localizedDescription;
            } else message = @"Open at login needs macOS 13 or later.";
        });
        return strdup(message.UTF8String);
    }
}
int preelock_request_gui_activation(const char *source, const char *correlation);
void preelock_install_notification_delegate(void);

int preelock_notification_permission(void) {
    // UNUserNotificationCenter crashes without an .app bundle (dev mode).
    BOOL bundled = NSBundle.mainBundle.bundleIdentifier != nil &&
        [NSBundle.mainBundle.bundleURL.pathExtension.lowercaseString isEqualToString:@"app"];
    if (!bundled) return 1;
    __block int status = 0;
    dispatch_semaphore_t wait = dispatch_semaphore_create(0);
    [UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
        if (settings.authorizationStatus == UNAuthorizationStatusAuthorized ||
            settings.authorizationStatus == UNAuthorizationStatusProvisional) {
            status = 1;
            dispatch_semaphore_signal(wait);
        } else if (settings.authorizationStatus == UNAuthorizationStatusDenied) {
            status = 0;
            dispatch_semaphore_signal(wait);
        } else {
            UNAuthorizationOptions options = UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
            [UNUserNotificationCenter.currentNotificationCenter requestAuthorizationWithOptions:options completionHandler:^(BOOL allowed, NSError *error) {
                status = (allowed && !error) ? 1 : 0;
                dispatch_semaphore_signal(wait);
            }];
        }
    }];
    dispatch_semaphore_wait(wait, dispatch_time(DISPATCH_TIME_NOW, 15*NSEC_PER_SEC));
    return status;
}
void preelock_request_notification_authorization(void) {
    BOOL bundled = NSBundle.mainBundle.bundleIdentifier != nil &&
        [NSBundle.mainBundle.bundleURL.pathExtension.lowercaseString isEqualToString:@"app"];
    if (!bundled) return;
    UNAuthorizationOptions options = UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
    [UNUserNotificationCenter.currentNotificationCenter requestAuthorizationWithOptions:options completionHandler:^(BOOL allowed, NSError *error) {
        (void)allowed;
        if (error) {
            NSLog(@"Preelock notification authorization error: %@", error.localizedDescription);
        }
    }];
}
// Persist the click context (no user content) so the GUI can consume it
// exactly once after Notification Center has activated or cold-launched it.
static void vyWritePendingNotificationClick(NSString *correlation, NSString *requestId, NSString *actionId, NSString *kind) {
    NSDictionary *payload = @{
        @"correlation": correlation ?: @"",
        @"request_identifier": requestId ?: @"",
        @"action_identifier": actionId ?: @"",
        @"kind": kind ?: @"general",
        @"received_at_ms": @((long long)(NSDate.date.timeIntervalSince1970 * 1000.0)),
    };
    NSString *dir = vyDataDirectory();
    [NSFileManager.defaultManager createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    NSString *path = [dir stringByAppendingPathComponent:@"notification-click.json"];
    NSString *tmp = [path stringByAppendingString:@".tmp"];
    NSData *data = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    if (data == nil) return;
    if (![data writeToFile:tmp atomically:YES]) return;
    [NSFileManager.defaultManager removeItemAtPath:path error:nil];
    NSError *moveError = nil;
    if (![NSFileManager.defaultManager moveItemAtPath:tmp toPath:path error:&moveError]) {
        vyLifecycleLog(@"could not persist notification click: %@", moveError.localizedDescription);
    }
}

@interface VYAlerts : NSObject <UNUserNotificationCenterDelegate>
@end
@implementation VYAlerts
- (void)userNotificationCenter:(UNUserNotificationCenter *)center willPresentNotification:(UNNotification *)notification withCompletionHandler:(void (^)(UNNotificationPresentationOptions options))completionHandler {
    (void)center;
    // macOS only asks the app when the app is FRONTMOST; otherwise it shows
    // the banner itself. Logging the answer is what makes "the notification
    // arrived but never popped" debuggable (2026-11-29).
    vyLifecycleLog(@"event=notification_present pid=%d ident=%@ active=%d",
                   getpid(), notification.request.identifier ?: @"-",
                   (int)(NSApp != nil && NSApp.isActive));
    // Foreground presentation options. `list` is deliberately NOT returned:
    // it means "put it in Notification Center", and with `list` present macOS
    // satisfied the request by filing the notification — which is exactly the
    // report from users closing the app during a session: the sound played and
    // the message was waiting in Notification Center, but nothing ever popped.
    // The notification still reaches Notification Center, because that is the
    // delivery destination (`Delivering ... to [.alert .lockScreen
    // .notificationCenter]`), not a presentation option of the app.
    // Never return `none`: that silently files the notification.
    //
    // HONEST LIMIT, measured on macOS 26 (2026-11-29): this answer is only
    // honoured when Preelock is NOT the active app. With Preelock frontmost,
    // macOS consults the delegate (`event=notification_present active=1`),
    // logs `Presenting deferred`, and then shows nothing — for `.banner` and
    // for `.alert` alike. That is why the close-refused message is also
    // delivered inside the window (see `AppNotice` / `preelock-notice`):
    // refusing a close only ever happens while the user is in the app, so an
    // OS banner can never be the channel that reaches them.
    completionHandler(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionSound);
}
// The GUI owns this delegate. Notification Center activates or cold-launches
// the GUI before delivering the response, so the callback only persists the
// click context for the GUI to consume.
- (void)userNotificationCenter:(UNUserNotificationCenter *)center didReceiveNotificationResponse:(UNNotificationResponse *)response withCompletionHandler:(void (^)(void))completionHandler {
    (void)center;
    NSString *correlation = NSUUID.UUID.UUIDString;
    UNNotificationRequest *request = response.notification.request;
    NSString *kind = request.content.userInfo[@"preelock_kind"];
    if (![kind isKindOfClass:[NSString class]] || kind.length == 0) kind = @"general";
    vyLifecycleLog(@"event=notification_click pid=%d correlation=%@ request=%@ action=%@ kind=%@",
                   getpid(), correlation, request.identifier, response.actionIdentifier, kind);
    vyWritePendingNotificationClick(correlation, request.identifier, response.actionIdentifier, kind);
    // Always complete the response; a click must never block Notification Center.
    if (completionHandler) {
        completionHandler();
    }
}
@end

// Install before the GUI run loop starts so a cold-launch click is queued and
// delivered after the GUI owns the application identity.
void preelock_install_notification_delegate(void) {
    if (!vyIsBundledApp()) return;
    vyWarnIfHeadlessIdentityLeaked("install_notification_delegate");
    static VYAlerts *delegate;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        delegate = [VYAlerts new];
        UNUserNotificationCenter.currentNotificationCenter.delegate = delegate;
        vyLifecycleLog(@"event=notification_delegate_installed pid=%d", getpid());
    });
}

/// Post a notification and stay alive until the notification centre answers.
///
/// A short-lived process (the CLI, anything that posts and then exits) must
/// use this. `addNotificationRequest:` returns as soon as the request is
/// handed to XPC, but `usernoted` validates the *sender* by pid when it
/// processes it. If the process already exited, that lookup fails — seen
/// directly in the system log as `SecTaskLoadEntitlements: failed to get
/// cs_flags, error=3` (ESRCH, "No such process") — and the notification is
/// dropped although the call reported success. Long-lived processes (the GUI,
/// the background engine) are unaffected, which is why only `--test-notify`
/// was silently broken.
///
/// `wait_ms == 0` keeps the original fire-and-forget behaviour. Waiting runs
/// the main run loop, which is what drains the main queue where the completion
/// handler is delivered; off the main thread there is no run loop to service,
/// so it falls back to a bounded sleep that still keeps the pid alive long
/// enough to be validated.
///
/// Returns 0 accepted, 1 rejected by the notification centre, -1 no reply
/// before the deadline, -2 not a bundled app (osascript fallback used).
static int preelock_notify_inner(const char *identifier, const char *kind,
                                 const char *title, const char *body,
                                 int wait_ms, char *error_out, size_t error_cap) {
    BOOL bundled = NSBundle.mainBundle.bundleIdentifier != nil &&
        [NSBundle.mainBundle.bundleURL.pathExtension.lowercaseString isEqualToString:@"app"];
    if (!bundled) {
        // Fallback for development/unbundled test mode: trigger macOS notification via osascript
        @autoreleasepool {
            NSString *nsTitle = [NSString stringWithUTF8String:title ? title : "Preelock"];
            NSString *nsBody = [NSString stringWithUTF8String:body ? body : ""];
            NSString *escapedTitle = [nsTitle stringByReplacingOccurrencesOfString:@"\"" withString:@"\\\""];
            NSString *escapedBody = [nsBody stringByReplacingOccurrencesOfString:@"\"" withString:@"\\\""];
            NSString *script = [NSString stringWithFormat:@"display notification \"%@\" with title \"%@\" sound name \"default\"", escapedBody, escapedTitle];
            NSTask *task = [NSTask new];
            task.launchPath = @"/usr/bin/osascript";
            task.arguments = @[@"-e", script];
            [task launch];
        }
        return -2;
    }
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = [NSString stringWithUTF8String:title ? title : "Preelock"];
    content.body = [NSString stringWithUTF8String:body ? body : ""];
    content.sound = [UNNotificationSound defaultSound];
    // Only a non-sensitive kind travels with the request (never the text), so
    // a cold launch can tell what the click was about without logging content.
    NSString *kindString = (kind && kind[0]) ? [NSString stringWithUTF8String:kind] : @"general";
    content.userInfo = @{ @"preelock_kind": kindString };
    content.threadIdentifier = @"com.preelock.desktop.notifications";
    // A caller-supplied identifier makes one reminder replace itself instead of
    // stacking a duplicate banner; a missing one falls back to a unique id.
    NSString *requestId = (identifier && identifier[0]) ? [NSString stringWithUTF8String:identifier] : NSUUID.UUID.UUIDString;
    UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:requestId content:content trigger:nil];
    __block int outcome = -1;
    __block NSString *failure = nil;
    dispatch_semaphore_t done = wait_ms > 0 ? dispatch_semaphore_create(0) : NULL;
    [UNUserNotificationCenter.currentNotificationCenter addNotificationRequest:request withCompletionHandler:^(NSError *error) {
        if (error) {
            failure = error.localizedDescription ?: @"unknown error";
            outcome = 1;
            NSLog(@"Preelock notification unavailable: %@", failure);
        } else {
            outcome = 0;
        }
        if (done) dispatch_semaphore_signal(done);
    }];
    if (wait_ms <= 0) return 0;
    // Give the reply a chance to arrive. The main queue is only drained by the
    // main run loop, so this has to pump it when it is running on the main
    // thread (the CLI does); elsewhere a short sleep still keeps the pid
    // alive, which is the part that actually decides delivery.
    const int step_ms = 50;
    int waited = 0;
    while (waited < wait_ms) {
        if (done && dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)step_ms * NSEC_PER_MSEC)) == 0) {
            break;
        }
        if (!done) {
            usleep((useconds_t)step_ms * 1000);
        }
        if ([NSThread isMainThread]) {
            CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.005, true);
        }
        waited += step_ms;
    }
    if (error_out && error_cap > 0) {
        NSString *message = failure ?: @"";
        snprintf(error_out, error_cap, "%s", message.UTF8String ?: "");
    }
    return outcome;
}

void preelock_notify_ctx(const char *identifier, const char *kind, const char *title, const char *body) {
    preelock_notify_inner(identifier, kind, title, body, 0, NULL, 0);
}

int preelock_notify_ctx_wait(const char *identifier, const char *kind,
                             const char *title, const char *body,
                             int timeout_ms, char *error_out, int error_cap) {
    return preelock_notify_inner(identifier, kind, title, body,
                                 timeout_ms > 0 ? timeout_ms : 2000,
                                 error_out, (size_t)(error_cap > 0 ? error_cap : 0));
}

// The daily focus reminder is handed to the system as a weekly calendar
// trigger — one request per selected weekday — so Notification Center delivers
// it at the set time even when Preelock is not running, and clicking it
// activates (or launches) the app, because the request belongs to this bundle.
//
// The whole `preelock-reminder-` set is replaced on every change: the old
// requests are read, removed and the new ones added inside the same reply
// handler, so the XPC messages stay in order. An old time or an unselected day
// can therefore never fire after the user edits the reminder, and turning the
// reminder off leaves nothing scheduled.
//
// Returns 0 when scheduled (or removed), -1 for a bad time, -2 for a
// non-bundled development build (no notification identity to schedule with).
// An empty day list cancels every scheduled reminder.
int preelock_schedule_daily_reminder(const char *time, const char *days,
                                     const char *title, const char *body,
                                     int sound) {
    if (!vyIsBundledApp()) return -2;
    @autoreleasepool {
        NSArray<NSString *> *clock =
            [[NSString stringWithUTF8String:time ? time : ""] componentsSeparatedByString:@":"];
        if (clock.count != 2) return -1;
        NSInteger hour = clock[0].integerValue;
        NSInteger minute = clock[1].integerValue;
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return -1;
        // Preference weekday numbering is 0 = Sunday; NSDateComponents.weekday
        // is 1 = Sunday.
        NSMutableArray<NSNumber *> *weekdays = [NSMutableArray array];
        NSString *list = [NSString stringWithUTF8String:days ? days : ""];
        for (NSString *piece in [list componentsSeparatedByString:@","]) {
            NSString *trimmed = [piece stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
            if (trimmed.length == 0) continue;
            NSInteger day = trimmed.integerValue;
            if (day < 0 || day > 6) continue;
            NSNumber *weekday = @(day + 1);
            if (![weekdays containsObject:weekday]) [weekdays addObject:weekday];
        }
        NSString *nsTitle = [NSString stringWithUTF8String:title ? title : "Time to focus"];
        NSString *nsBody = [NSString stringWithUTF8String:body ? body : ""];
        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        [center getPendingNotificationRequestsWithCompletionHandler:^(NSArray<UNNotificationRequest *> *requests) {
            NSMutableArray<NSString *> *stale = [NSMutableArray array];
            for (UNNotificationRequest *request in requests) {
                if ([request.identifier hasPrefix:@"preelock-reminder-"]) {
                    [stale addObject:request.identifier];
                }
            }
            if (stale.count > 0) {
                [center removePendingNotificationRequestsWithIdentifiers:stale];
            }
            for (NSNumber *weekday in weekdays) {
                UNMutableNotificationContent *content = [UNMutableNotificationContent new];
                content.title = nsTitle;
                content.body = nsBody;
                if (sound) content.sound = [UNNotificationSound defaultSound];
                // Only the non-sensitive kind travels with the request (never
                // the reminder text) so a cold-launch click is understood.
                content.userInfo = @{ @"preelock_kind": @"reminder" };
                content.threadIdentifier = @"com.preelock.desktop.notifications";
                NSDateComponents *components = [NSDateComponents new];
                components.weekday = weekday.integerValue;
                components.hour = hour;
                components.minute = minute;
                UNCalendarNotificationTrigger *trigger =
                    [UNCalendarNotificationTrigger triggerWithDateMatchingComponents:components repeats:YES];
                NSString *identifier =
                    [NSString stringWithFormat:@"preelock-reminder-%@", weekday];
                UNNotificationRequest *request =
                    [UNNotificationRequest requestWithIdentifier:identifier content:content trigger:trigger];
                [center addNotificationRequest:request withCompletionHandler:^(NSError *error) {
                    if (error) {
                        NSLog(@"Preelock reminder scheduling failed: %@", error.localizedDescription);
                    }
                }];
            }
        }];
        return 0;
    }
}

void preelock_cancel_daily_reminder(void) {
    if (!vyIsBundledApp()) return;
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    [center getPendingNotificationRequestsWithCompletionHandler:^(NSArray<UNNotificationRequest *> *requests) {
        NSMutableArray<NSString *> *stale = [NSMutableArray array];
        for (UNNotificationRequest *request in requests) {
            if ([request.identifier hasPrefix:@"preelock-reminder-"]) {
                [stale addObject:request.identifier];
            }
        }
        if (stale.count > 0) {
            [center removePendingNotificationRequestsWithIdentifiers:stale];
        }
    }];
}

void preelock_sound(float volume) {
    if (volume <= 0.0f) return;
    dispatch_block_t play = ^{
        @autoreleasepool {
            NSSound *sound = [NSSound soundNamed:@"Glass"];
            if (!sound) return;
            [sound stop];
            sound.volume = volume;
            [sound play];
        }
    };
    if ([NSThread isMainThread]) {
        play();
    } else if (NSApp != nil && [NSApp isRunning]) {
        dispatch_async(dispatch_get_main_queue(), play);
    } else {
        play();
    }
}
char *preelock_file_panel(int save, const char *filename) {
    @autoreleasepool {
        __block NSString *path = @"";
        NSString *name = [NSString stringWithUTF8String:filename];
        onMain(^{
            [NSApp activateIgnoringOtherApps:YES];
            if (save) {
                NSSavePanel *panel = NSSavePanel.savePanel;
                panel.nameFieldStringValue = name;
                panel.canCreateDirectories = YES;
                if ([panel runModal] == NSModalResponseOK) path = panel.URL.path;
            } else {
                NSOpenPanel *panel = NSOpenPanel.openPanel;
                panel.canChooseDirectories = NO; panel.allowsMultipleSelection = NO;
                panel.message = @"Choose a Preelock backup (.json).";
                if ([panel runModal] == NSModalResponseOK) path = panel.URL.path;
            }
        });
        return strdup(path.UTF8String);
    }
}

// AppKit's terminate: path bypasses Tauri's ExitRequested on macOS.
static void (*vyQuitRequest)(void);
static void (*vySystemShutdown)(void);
static volatile int vyTerminationApproved = 0;

void preelock_approve_quit(void) {
    vyTerminationApproved = 1;
    onMain(^{
        if (NSApp) {
            [NSApp terminate:nil];
        }
    });
}

static NSApplicationTerminateReply vyShouldTerminate(id self, SEL selector, NSApplication *sender) {
    (void)self; (void)selector; (void)sender;
    // If termination was approved by the authoritative quit handler, exit immediately.
    if (vyTerminationApproved) {
        return NSTerminateNow;
    }
    // Let macOS shut down/log out. SQLite checkpoints retain unfinished work.
    NSAppleEventDescriptor *event = NSAppleEventManager.sharedAppleEventManager.currentAppleEvent;
    OSType reason = [[event attributeDescriptorForKeyword:kAEQuitReason] typeCodeValue];
    if (reason == kAELogOut || reason == kAEShutDown || reason == kAERestart) {
        if (vySystemShutdown) vySystemShutdown();
        return NSTerminateNow;
    }
    if (vyQuitRequest) vyQuitRequest();
    return NSTerminateCancel;
}
int preelock_install_quit_guard(void (*callback)(void), void (*shutdown)(void)) {
    __block BOOL installed = NO;
    vyWarnIfHeadlessIdentityLeaked("install_quit_guard");
    onMain(^{
        Class delegateClass = [NSApp.delegate class];
        if (!delegateClass) return;
        // Add only our missing delegate method; never replace Tauri's delegate.
        installed = class_addMethod(delegateClass, @selector(applicationShouldTerminate:),
                                    (IMP)vyShouldTerminate, "Q@:@");
        if (installed) { vyQuitRequest = callback; vySystemShutdown = shutdown; }
    });
    return installed;
}

// There is deliberately no `preelock_hide_from_dock` /
// `preelock_set_prohibited_activation_policy` any more. Both existed to make a
// second process of this bundle invisible, and both did the opposite: they
// created the application identity that puts an icon in the Dock. A second
// menu-bar process cannot be made invisible — it can only avoid becoming an
// application in the first place, which is impossible for a Tauri process.
// The `--tray` handover is therefore gone; see `src-tauri/src/tray.rs`.

void preelock_pump_runloop(double seconds) {
    @autoreleasepool {
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, seconds, false);
    }
}

// Bring the Preelock GUI application to the foreground over all other apps.
void preelock_activate_app(void) {
    vyWarnIfHeadlessIdentityLeaked("activate_app");
    onMain(^{
        if (NSApp) {
            [NSApp unhide:nil];
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
            [NSApp activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop
        }
    });
}

// Notification Center launches the app itself for a cold default-action
// click. Its delegate must not race that LaunchServices launch with NSTask.
// A second instance never cold launches either; it only activates the primary GUI.
int preelock_gui_request_allows_cold_launch(const char *source) {
    NSString *sourceString = source ? [NSString stringWithUTF8String:source] : nil;
    return ![sourceString isEqualToString:@"notification"] && ![sourceString isEqualToString:@"second_instance"];
}

// THE single GUI entry point for every process mode. Returns:
//   1 = legacy activated result,
//   2 = LaunchServices accepted an open/activate request,
//   4 = Notification Center owns the cold launch after a notification click,
//   0 = nothing could be done (not inside an .app bundle, launch failed).
//
// Use the system's normal app-open path so LaunchServices coalesces concurrent
// requests from the Dock, notification center, tray, CLI, and supervisor.
// Headless callers must not query NSWorkspace to discover or activate the GUI.
int preelock_request_gui_activation(const char *source, const char *correlation) {
    vyWarnIfHeadlessIdentityLeaked("request_gui_activation");
    NSString *corr = (correlation && correlation[0]) ? [NSString stringWithUTF8String:correlation] : @"";
    NSString *sourceString = (source && source[0]) ? [NSString stringWithUTF8String:source] : @"unknown";
    NSString *lockPath = [vyDataDirectory() stringByAppendingPathComponent:@"gui.lock"];
    NSString *lockContent = [NSString stringWithContentsOfFile:lockPath encoding:NSUTF8StringEncoding error:nil];
    pid_t lockPid = (pid_t)[lockContent stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].intValue;
    if (lockPid == getpid()) {
        vyLifecycleLog(@"event=gui_request result=self source=%@ correlation=%@", sourceString, corr);
        return 3;
    }
    if (lockPid > 0 && kill(lockPid, 0) == 0) {
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:lockPid];
        if (app != nil) {
            [app activateWithOptions:NSApplicationActivateAllWindows];
            vyLifecycleLog(@"event=gui_request result=activated_existing_pid source=%@ correlation=%@ pid=%d",
                           sourceString, corr, lockPid);
            return 1;
        }
    }
    if ([sourceString isEqualToString:@"second_instance"]) {
        vyLifecycleLog(@"event=gui_request result=second_instance_coalesced source=%@ correlation=%@",
                       sourceString, corr);
        return 1;
    }
    if (!preelock_gui_request_allows_cold_launch(sourceString.UTF8String)) {
        vyLifecycleLog(@"event=gui_request result=deferred_to_system source=%@ correlation=%@",
                       sourceString, corr);
        return 4;
    }
    NSURL *bundleURL = NSBundle.mainBundle.bundleURL;
    if (bundleURL == nil ||
        ![bundleURL.pathExtension.lowercaseString isEqualToString:@"app"]) {
        vyLifecycleLog(@"event=gui_request result=unbundled source=%@ correlation=%@",
                       sourceString, corr);
        return 0;
    }
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/bin/open"];
    NSMutableArray<NSString *> *arguments = [NSMutableArray arrayWithArray:@[
        @"--env", [NSString stringWithFormat:@"PREELOCK_LAUNCH_SOURCE=%@", sourceString],
        @"-a", bundleURL.path
    ]];
    if (corr.length > 0) {
        [arguments insertObjects:@[@"--env", [NSString stringWithFormat:@"PREELOCK_CORRELATION_ID=%@", corr]]
                         atIndexes:[NSIndexSet indexSetWithIndexesInRange:NSMakeRange(2, 2)]];
    }
    NSString *dataDirectory = NSProcessInfo.processInfo.environment[@"PREELOCK_DATA_DIR"];
    if (dataDirectory.length > 0) {
        [arguments insertObjects:@[@"--env", [NSString stringWithFormat:@"PREELOCK_DATA_DIR=%@", dataDirectory]]
                         atIndexes:[NSIndexSet indexSetWithIndexesInRange:NSMakeRange(2, 2)]];
    }
    task.arguments = arguments;
    task.standardOutput = [NSFileHandle fileHandleWithNullDevice];
    task.standardError = [NSFileHandle fileHandleWithNullDevice];
    NSError *spawnError = nil;
    if (![task launchAndReturnError:&spawnError]) {
        vyLifecycleLog(@"event=gui_launch_failed correlation=%@ error=%@",
                       corr, spawnError.localizedDescription ?: @"could not start LaunchServices request");
        return 0;
    }
    [task waitUntilExit];
    if (task.terminationStatus != 0) {
        vyLifecycleLog(@"event=gui_launch_failed correlation=%@ status=%d",
                       corr, task.terminationStatus);
        return 0;
    }
    vyLifecycleLog(@"event=gui_request result=launched source=%@ correlation=%@",
                   sourceString, corr);
    return 2;
}

// Screen Time row icons: the app's real icon as a base64 PNG string
// (96px, so a 30-row list stays small), or NULL when no icon resolves.
// `identity` is a bundle id (e.g. com.brave.Browser) or a file path
// (bare executables such as the dev binary). A path inside an .app
// bundle resolves to the bundle itself so the bundle icon is returned.
// AppKit work runs on the main thread, like the other preelock_* calls.
char *preelock_app_icon(const char *identity) {
    @autoreleasepool {
        if (!identity || !identity[0]) return NULL;
        __block char *result = NULL;
        onMain(^{
            NSString *ident = [NSString stringWithUTF8String:identity];
            NSString *path = nil;
            if ([ident containsString:@"/"]) {
                NSRange appRange = [ident rangeOfString:@".app/" options:NSBackwardsSearch];
                if (appRange.location != NSNotFound) {
                    path = [ident substringToIndex:appRange.location + 4];
                } else {
                    path = ident;
                }
            } else {
                path = [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:ident].path;
            }
            if (!path.length) return;
            if (![NSFileManager.defaultManager fileExistsAtPath:path]) return;
            NSImage *icon = [NSWorkspace.sharedWorkspace iconForFile:path];
            if (!icon) return;
            // Shrink to 96px (retina-sharp at the 40pt row tile) so the
            // PNG stays small instead of shipping the full-size icon.
            NSImage *small = [[NSImage alloc] initWithSize:NSMakeSize(96, 96)];
            [small lockFocus];
            [icon drawInRect:NSMakeRect(0, 0, 96, 96)
                    fromRect:NSZeroRect
                   operation:NSCompositingOperationSourceOver
                    fraction:1.0
              respectFlipped:YES
                       hints:nil];
            [small unlockFocus];
            NSData *tiff = small.TIFFRepresentation;
            if (!tiff) return;
            NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:tiff];
            if (!rep) return;
            NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
            if (!png.length) return;
            result = strdup([png base64EncodedStringWithOptions:0].UTF8String);
        });
        return result;
    }
}
