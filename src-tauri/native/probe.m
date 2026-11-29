// Read-only integration probe. Does not request permission, hide apps or open a camera.
#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <string.h>
extern char *preelock_apps(void); extern char *preelock_sample(void); extern int preelock_camera_permission(void); extern void preelock_free(char *);
extern int preelock_gui_request_allows_cold_launch(const char *);
extern void preelock_init_background_daemon(void);
extern int preelock_headless_identity_violation(void);
extern int preelock_application_identity_count(void);
extern char *preelock_web_sample(void);
extern int preelock_browser_automation(const char *, int);
// The single-identity invariant, asserted here because it can only be
// measured against the real native library. LaunchServices identifies an
// application by bundle id; a headless mode that creates an NSApplication
// registers a second com.preelock.desktop identity, and that second identity
// is what left duplicate, unquittable Dock icons and made `open -a` fail with
// -600 after a Force Quit. `preelock_init_background_daemon` must therefore
// stay AppKit-free, and every native API the engine needs must keep working
// without an application identity.
static int probeSingleIdentityRule(void) {
    if (preelock_application_identity_count() != 0) {
        fprintf(stderr, "FAIL: an NSApplication already existed before the headless entry point\n");
        return 1;
    }
    preelock_init_background_daemon();
    if (preelock_headless_identity_violation() != 0) {
        fprintf(stderr,
            "FAIL: --background/--attention registered a LaunchServices application identity.\n"
            "      A headless mode must not create an NSApplication or call TransformProcessType:\n"
            "      it adds a second com.preelock.desktop instance, which poisons `open -a`\n"
            "      (-600 procNotFound after a Force Quit) and leaves an unquittable Dock icon.\n");
        return 1;
    }
    // The APIs the engine depends on must keep answering with no identity.
    char *apps = preelock_apps(), *sample = preelock_sample(), *web = preelock_web_sample();
    long appsLength = apps ? (long)strlen(apps) : -1;
    int camera = preelock_camera_permission();
    // askUserIfNeeded = 0: read the Automation state, never raise a prompt.
    int automation = preelock_browser_automation("com.apple.Safari", 0);
    preelock_free(apps); preelock_free(sample); preelock_free(web);
    if (apps == NULL || sample == NULL) {
        fprintf(stderr, "FAIL: native sampling stopped working without an application identity\n");
        return 1;
    }
    if (preelock_headless_identity_violation() != 0) {
        fprintf(stderr, "FAIL: native sampling created an application identity\n");
        return 1;
    }
    printf("PASS: headless modes hold no LaunchServices identity after sampling "
           "(running-app JSON %ld bytes, camera authorization=%d, automation status=%d).\n",
           appsLength, camera, automation);
    return 0;
}
int main(void) {
    @autoreleasepool {
        if (preelock_gui_request_allows_cold_launch("notification") ||
            !preelock_gui_request_allows_cold_launch("supervisor") ||
            !preelock_gui_request_allows_cold_launch("cli")) return 1;
        char *apps=preelock_apps(), *sample=preelock_sample();
        NSArray *list=[NSJSONSerialization JSONObjectWithData:[[NSString stringWithUTF8String:apps] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
        NSDictionary *state=[NSJSONSerialization JSONObjectWithData:[[NSString stringWithUTF8String:sample] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
        preelock_free(apps);preelock_free(sample);
        if (![list isKindOfClass:NSArray.class] || ![state[@"idle_ms"] isKindOfClass:NSNumber.class] || ![state[@"pid"] isKindOfClass:NSNumber.class]) return 1;
        if (probeSingleIdentityRule() != 0) return 1;
        printf("PASS: running-app enumeration, foreground sample, idle API; camera authorization status=%d. No capture or restrictions activated.\n",preelock_camera_permission());
    } return 0;
}
