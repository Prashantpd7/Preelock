fn main() {
    if let Ok(channel) = std::env::var("PREELOCK_DIST_CHANNEL") {
        println!("cargo:rustc-env=PREELOCK_DIST_CHANNEL={channel}");
    }
    println!("cargo:rerun-if-env-changed=PREELOCK_DIST_CHANNEL");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        cc::Build::new()
            .file("native/macos.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .flag("-fobjc-exceptions")
            .compile("preelock_native");
        for framework in [
            "AppKit",
            "AVFoundation",
            "Vision",
            "UserNotifications",
            "ServiceManagement",
            "CoreGraphics",
            "CoreMedia",
            "CoreVideo",
            // Native website identification (Accessibility API).
            "ApplicationServices",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rerun-if-changed=native/macos.m");
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "snapshot",
            "settings_action",
            "execute",
            "capabilities",
            "focus_setup",
            "installed_applications",
            "open_setup",
            "request_camera",
            "reset_browser_pairing",
            "get_app_icon",
            "check_for_update",
            "install_and_relaunch_update",
            "notify_update_available",
            "open_store_update",
        ]),
    ))
    .expect("Tauri build configuration failed");
}
