use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

fn sha256_file_hex(path: &Path) -> Result<String, std::io::Error> {
    let bytes = fs::read(path)?;
    let digest = Sha256::digest(&bytes);
    let mut hex = String::with_capacity(digest.len() * 2);
    for b in digest {
        hex.push_str(&format!("{b:02x}"));
    }
    Ok(hex)
}

fn collect_dir_files(
    root: &Path,
    dir: &Path,
    out: &mut BTreeMap<String, PathBuf>,
) -> Result<(), std::io::Error> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            collect_dir_files(root, &path, out)?;
        } else if path.is_file() {
            if let Ok(rel) = path.strip_prefix(root) {
                let rel_posix = rel.to_string_lossy().replace('\\', "/");
                out.insert(rel_posix, path);
            }
        }
    }
    Ok(())
}

fn extract_index_asset_refs(html: &str) -> Vec<String> {
    let mut refs = Vec::new();
    let mut search_from = 0usize;
    while let Some(pos) = html[search_from..].find("assets/") {
        let start = search_from + pos;
        let tail = &html[start..];
        let end = tail.find(['"', '\'', ' ', '>']).unwrap_or(tail.len());
        let candidate = &tail[..end];
        if !candidate.is_empty() && !refs.iter().any(|r| r == candidate) {
            refs.push(candidate.to_string());
        }
        search_from = start + end.max(1);
    }
    refs.sort();
    refs
}

fn parse_bundled_extension_resources(conf_path: &Path) -> Vec<(String, PathBuf)> {
    let Ok(raw) = fs::read_to_string(conf_path) else {
        return Vec::new();
    };
    let mut items = BTreeMap::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("\"../browser-extension/") {
            if let Some(end_quote) = rest.find('"') {
                let filename = &rest[..end_quote];
                let rel = format!("browser-extension/{filename}");
                let src = PathBuf::from("../browser-extension").join(filename);
                if src.is_file() {
                    items.insert(rel, src);
                }
            }
        }
    }
    items.into_iter().collect()
}

fn generate_integrity_manifest() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=../dist");
    println!("cargo:rerun-if-changed=../browser-extension");

    let mut dist_hashes: Vec<(String, String)> = Vec::new();
    let mut html_refs: Vec<String> = Vec::new();
    let dist_root = Path::new("../dist");
    if dist_root.is_dir() {
        let mut files = BTreeMap::new();
        if collect_dir_files(dist_root, dist_root, &mut files).is_ok() {
            for (rel, path) in files {
                println!("cargo:rerun-if-changed={}", path.display());
                if rel.eq_ignore_ascii_case("index.html") {
                    if let Ok(html) = fs::read_to_string(&path) {
                        html_refs = extract_index_asset_refs(&html);
                    }
                    continue;
                }
                if let Ok(hash) = sha256_file_hex(&path) {
                    dist_hashes.push((rel, hash));
                }
            }
        }
    }

    let mut ext_hashes: Vec<(String, String)> = Vec::new();
    for (rel, path) in parse_bundled_extension_resources(Path::new("tauri.conf.json")) {
        println!("cargo:rerun-if-changed={}", path.display());
        if let Ok(hash) = sha256_file_hex(&path) {
            ext_hashes.push((rel, hash));
        }
    }

    let mut code = String::from("// Auto-generated build integrity manifest.\n");
    code.push_str("pub const FRONTEND_DIST_HASHES: &[(&str, &str)] = &[\n");
    for (rel, hash) in &dist_hashes {
        code.push_str(&format!("    ({rel:?}, {hash:?}),\n"));
    }
    code.push_str("];\n\n");

    code.push_str("pub const INDEX_HTML_REQUIRED_REFS: &[&str] = &[\n");
    for r in &html_refs {
        code.push_str(&format!("    {r:?},\n"));
    }
    code.push_str("];\n\n");

    code.push_str("pub const RESOURCE_EXTENSION_HASHES: &[(&str, &str)] = &[\n");
    for (rel, hash) in &ext_hashes {
        code.push_str(&format!("    ({rel:?}, {hash:?}),\n"));
    }
    code.push_str("];\n");

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR missing"));
    let manifest_path = out_dir.join("integrity_manifest.rs");
    let unchanged = fs::read_to_string(&manifest_path).is_ok_and(|existing| existing == code);
    if !unchanged {
        fs::write(&manifest_path, code).expect("failed writing integrity_manifest.rs");
    }
}

fn main() {
    generate_integrity_manifest();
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
            "security_guards",
            "integrity_status",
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
