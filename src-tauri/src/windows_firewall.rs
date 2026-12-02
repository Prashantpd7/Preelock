//! Preelock Windows Firewall (Outbound Packet Filter Equivalent) Module.
//!
//! Manages outbound block rules for Windows Defender Firewall using `netsh advfirewall`.
//! Safely isolated behind conditional compilation for Windows targets.

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use std::process::{Command, Stdio};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(target_os = "windows")]
fn run_netsh_silent(args: &[&str]) -> std::io::Result<std::process::ExitStatus> {
    Command::new("netsh")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
}

pub const PREELOCK_FIREWALL_GROUP: &str = "PreelockFocusBlock";

/// Shared Google frontend/edge IPv4 prefixes (1e100.net). Blocking a domain
/// hosted here by IP (e.g. youtube.com) also blocks Chrome Web Store and
/// Google Search; hosts-file and browser-extension enforcement still block it
/// by hostname.
#[cfg(any(target_os = "windows", test))]
const GOOGLE_SHARED_V4: &[(u32, u8)] = &[
    (0x40_E9_A0_00, 19), // 64.233.160.0/19
    (0x4A_7D_00_00, 16), // 74.125.0.0/16
    (0x6C_B1_00_00, 17), // 108.177.0.0/17
    (0x8E_FA_00_00, 15), // 142.250.0.0/15
    (0xAC_D9_00_00, 16), // 172.217.0.0/16
    (0xAC_FD_00_00, 16), // 172.253.0.0/16
    (0xAD_C2_00_00, 16), // 173.194.0.0/16
    (0xC0_B2_00_00, 15), // 192.178.0.0/15
    (0xD1_55_80_00, 17), // 209.85.128.0/17
    (0xD8_3A_C0_00, 19), // 216.58.192.0/19
    (0xD8_EF_20_00, 19), // 216.239.32.0/19
];

#[cfg(any(target_os = "windows", test))]
const GOOGLE_SHARED_V6_TOP32: &[u32] = &[
    0x2001_4860, // 2001:4860::/32
    0x2404_6800, // 2404:6800::/32
    0x2607_F8B0, // 2607:f8b0::/32
    0x2800_03F0, // 2800:3f0::/32
    0x2A00_1450, // 2a00:1450::/32
    0x2C0F_FB50, // 2c0f:fb50::/32
];

#[cfg(any(target_os = "windows", test))]
pub(crate) fn is_shared_google_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let addr = u32::from(v4);
            GOOGLE_SHARED_V4.iter().any(|&(net, prefix)| {
                let mask = if prefix == 0 {
                    0
                } else {
                    !0u32 << (32 - prefix)
                };
                (addr & mask) == net
            })
        }
        std::net::IpAddr::V6(v6) => {
            let segs = v6.segments();
            let top32 = ((segs[0] as u32) << 16) | (segs[1] as u32);
            GOOGLE_SHARED_V6_TOP32.contains(&top32)
        }
    }
}

/// Checks whether a background generation counter still matches `expected_gen`.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn generation_matches(
    gen_counter: &std::sync::atomic::AtomicU64,
    expected_gen: u64,
) -> bool {
    gen_counter.load(std::sync::atomic::Ordering::Acquire) == expected_gen
}

/// Applies outbound TCP/UDP firewall block rules for resolved IP addresses.
#[allow(unused_variables)]
pub fn apply_firewall_rules(domains: &[String]) -> Result<(), String> {
    static STATIC_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    apply_firewall_rules_if_current(domains, &STATIC_GEN, 0)
}

/// Applies outbound TCP/UDP firewall block rules only while `gen_counter == expected_gen`,
/// allowing slow DNS resolution to abort cleanly if superseded by a newer update or clear.
#[allow(unused_variables)]
pub fn apply_firewall_rules_if_current(
    domains: &[String],
    gen_counter: &std::sync::atomic::AtomicU64,
    expected_gen: u64,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if !generation_matches(gen_counter, expected_gen) {
            return Ok(());
        }
        // 1. Clear any prior Preelock firewall rules
        clear_firewall_rules()?;

        if domains.is_empty() {
            return Ok(());
        }

        // 2. Collect protected Chrome Web Store & search host IPs unless explicitly blocked
        let mut protected_ips = std::collections::HashSet::new();
        let requested: std::collections::HashSet<String> = domains
            .iter()
            .map(|d| crate::dns_proxy::normalize_domain(d))
            .filter(|d| !d.is_empty())
            .collect();
        for host in crate::focus::extension_store_hosts()
            .into_iter()
            .chain(crate::focus::search_engine_hosts())
        {
            if !generation_matches(gen_counter, expected_gen) {
                return Ok(());
            }
            let bare = crate::dns_proxy::normalize_domain(&host);
            if requested.contains(&bare) {
                continue;
            }
            if let Ok(addrs) = std::net::ToSocketAddrs::to_socket_addrs(&(format!("{host}:80")[..]))
            {
                for addr in addrs {
                    protected_ips.insert(addr.ip());
                }
            }
        }

        // 3. Resolve domain IPs (Windows system resolver)
        let mut ips = Vec::new();
        for domain in domains {
            if !generation_matches(gen_counter, expected_gen) {
                return Ok(());
            }
            let bare = domain.trim().trim_start_matches("www.");
            if let Ok(addrs) = std::net::ToSocketAddrs::to_socket_addrs(&(format!("{bare}:80")[..]))
            {
                for addr in addrs {
                    if is_shared_google_ip(addr.ip()) || protected_ips.contains(&addr.ip()) {
                        continue;
                    }
                    let ip_str = addr.ip().to_string();
                    if !ips.contains(&ip_str) {
                        ips.push(ip_str);
                    }
                }
            }
        }

        if ips.is_empty() || !generation_matches(gen_counter, expected_gen) {
            return Ok(());
        }

        let ip_list = ips.join(",");

        // 3. Add outbound TCP block rule
        let tcp_rule_name = format!("name={PREELOCK_FIREWALL_GROUP}_TCP");
        let remote_ip = format!("remoteip={ip_list}");
        let tcp_status = run_netsh_silent(&[
            "advfirewall",
            "firewall",
            "add",
            "rule",
            &tcp_rule_name,
            "dir=out",
            "action=block",
            &remote_ip,
            "protocol=TCP",
            "remoteport=80,443",
        ])
        .map_err(|e| format!("Failed to add Windows Firewall TCP rule: {e}"))?;

        // 4. Add outbound UDP block rule (QUIC / HTTP3)
        let udp_rule_name = format!("name={PREELOCK_FIREWALL_GROUP}_UDP");
        let udp_status = run_netsh_silent(&[
            "advfirewall",
            "firewall",
            "add",
            "rule",
            &udp_rule_name,
            "dir=out",
            "action=block",
            &remote_ip,
            "protocol=UDP",
            "remoteport=80,443,853",
        ])
        .map_err(|e| format!("Failed to add Windows Firewall UDP rule: {e}"))?;

        if !tcp_status.success() || !udp_status.success() {
            log::warn!("[WINDOWS_FIREWALL] Netsh rule creation returned non-zero exit code");
        }

        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(())
    }
}

/// Clears all Preelock outbound firewall block rules.
pub fn clear_firewall_rules() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let tcp_rule_name = format!("name={PREELOCK_FIREWALL_GROUP}_TCP");
        let _ = run_netsh_silent(&["advfirewall", "firewall", "delete", "rule", &tcp_rule_name]);

        let udp_rule_name = format!("name={PREELOCK_FIREWALL_GROUP}_UDP");
        let _ = run_netsh_silent(&["advfirewall", "firewall", "delete", "rule", &udp_rule_name]);

        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{generation_matches, is_shared_google_ip};
    use std::net::IpAddr;

    #[test]
    fn shared_google_ips_are_detected_and_normal_ips_are_not() {
        for shared in [
            "192.178.158.100",
            "192.178.177.101",
            "142.251.152.4",
            "172.217.115.4",
            "2404:6800:4013:807::8a",
            "2001:4860:482d:400::",
        ] {
            let ip: IpAddr = shared.parse().unwrap();
            assert!(
                is_shared_google_ip(ip),
                "{shared} must be treated as shared"
            );
        }
        for dedicated in [
            "1.1.1.1",
            "93.184.216.34",
            "2606:2800:220:1:248:1893:25c8:1946",
        ] {
            let ip: IpAddr = dedicated.parse().unwrap();
            assert!(
                !is_shared_google_ip(ip),
                "{dedicated} should not be skipped"
            );
        }
    }

    #[test]
    fn firewall_generation_abort_detects_superseded_work() {
        let gen = std::sync::atomic::AtomicU64::new(4);
        assert!(generation_matches(&gen, 4));
        gen.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        assert!(!generation_matches(&gen, 4));
        assert!(generation_matches(&gen, 5));
    }
}
