import Foundation

public struct HelperState: Codable {
    public var activeOwners: [String: [String]]
    public var ownerLeases: [String: UInt64]?
    public var strictUntil: UInt64?
    public var lastRefresh: UInt64

    public init(
        activeOwners: [String: [String]] = [:],
        ownerLeases: [String: UInt64]? = [:],
        strictUntil: UInt64? = nil,
        lastRefresh: UInt64 = 0
    ) {
        self.activeOwners = activeOwners
        self.ownerLeases = ownerLeases
        self.strictUntil = strictUntil
        self.lastRefresh = lastRefresh
    }
}

public class StateStore {
    public static let stateDir = "/var/db/preelock"
    public static let stateFile = "/var/db/preelock/helper_state.json"

    private static let lock = NSLock()
    private static var current = load()

    private static func toSeconds(_ raw: UInt64) -> UInt64 {
        raw > 100_000_000_000 ? (raw / 1000) : raw
    }

    public static func load() -> HelperState {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: stateFile)),
              let state = try? JSONDecoder().decode(HelperState.self, from: data) else {
            return HelperState()
        }
        return state
    }

    public static func save(_ state: HelperState) {
        try? FileManager.default.createDirectory(atPath: stateDir, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(state) {
            try? data.write(to: URL(fileURLWithPath: stateFile))
        }
    }

    public static func apply(
        owner: String,
        domains: [String],
        strictUntil: UInt64?,
        leaseUntil: UInt64? = nil
    ) -> [String] {
        lock.lock()
        defer { lock.unlock() }

        var state = load()
        let cleaned = domains
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }

        var leases = state.ownerLeases ?? [:]
        if cleaned.isEmpty {
            state.activeOwners.removeValue(forKey: owner)
            leases.removeValue(forKey: owner)
        } else {
            state.activeOwners[owner] = Array(Set(cleaned)).sorted()
            if let lease = leaseUntil {
                leases[owner] = toSeconds(lease)
            } else if let strict = strictUntil {
                leases[owner] = toSeconds(strict)
            }
        }
        state.ownerLeases = leases

        if let strict = strictUntil {
            let strictSecs = toSeconds(strict)
            if strictSecs > (state.strictUntil ?? 0) {
                state.strictUntil = strictSecs
            }
        }
        state.lastRefresh = UInt64(Date().timeIntervalSince1970)
        save(state)
        current = state
        return allDomains(from: state)
    }

    public static func renew(owner: String, leaseUntil: UInt64) -> Bool {
        lock.lock()
        defer { lock.unlock() }

        var state = load()
        guard state.activeOwners[owner] != nil else {
            return false
        }
        var leases = state.ownerLeases ?? [:]
        leases[owner] = toSeconds(leaseUntil)
        state.ownerLeases = leases
        state.lastRefresh = UInt64(Date().timeIntervalSince1970)
        save(state)
        current = state
        return true
    }

    /// Drops every owner whose lease deadline has expired (or legacy `"session"`
    /// entries whose `strictUntil` expired or was unset). Returns `true` when at
    /// least one owner was removed.
    public static func pruneExpiredOwners(now: UInt64 = UInt64(Date().timeIntervalSince1970)) -> Bool {
        lock.lock()
        defer { lock.unlock() }

        var state = load()
        var leases = state.ownerLeases ?? [:]
        var changed = false

        for owner in Array(state.activeOwners.keys) {
            let expired: Bool
            if let lease = leases[owner] {
                expired = now >= toSeconds(lease)
            } else if owner == "session" {
                let strictSecs = state.strictUntil.map(toSeconds) ?? 0
                expired = now >= strictSecs
            } else {
                expired = false
            }
            if expired {
                state.activeOwners.removeValue(forKey: owner)
                leases.removeValue(forKey: owner)
                changed = true
            }
        }

        if changed {
            state.ownerLeases = leases
            if state.activeOwners["session"] == nil || state.activeOwners.isEmpty {
                state.strictUntil = nil
            }
            state.lastRefresh = now
            save(state)
            current = state
        }
        return changed
    }

    public static func clear(owner: String, force: Bool = false) -> (success: Bool, remainingDomains: [String], error: String?) {
        lock.lock()
        defer { lock.unlock() }

        var state = load()
        let now = UInt64(Date().timeIntervalSince1970)

        if !force, let strict = state.strictUntil {
            let strictSecs = toSeconds(strict)
            if now < strictSecs {
                return (false, allDomains(from: state), "Strict mode is active until \(strictSecs). Cannot clear block early.")
            }
        }

        state.activeOwners.removeValue(forKey: owner)
        state.ownerLeases?.removeValue(forKey: owner)
        // If the session owner is cleared or no owners remain, reset strictUntil
        if owner == "session" || state.activeOwners.isEmpty {
            state.strictUntil = nil
        }
        state.lastRefresh = now
        save(state)
        current = state
        return (true, allDomains(from: state), nil)
    }

    public static func allDomains() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return allDomains(from: load())
    }

    public static func firewallDomains() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return firewallDomains(from: load())
    }

    public static func getStrictUntil() -> UInt64? {
        lock.lock()
        defer { lock.unlock() }
        let state = load()
        let now = UInt64(Date().timeIntervalSince1970)
        if let strict = state.strictUntil {
            let strictSecs = strict > 100_000_000_000 ? (strict / 1000) : strict
            if now < strictSecs {
                return strictSecs
            }
        }
        return nil
    }

    public static func reset() {
        lock.lock()
        defer { lock.unlock() }
        try? FileManager.default.removeItem(atPath: stateFile)
        current = HelperState()
    }

    private static func allDomains(from state: HelperState) -> [String] {
        var set = Set<String>()
        for list in state.activeOwners.values {
            for d in list {
                set.insert(d)
            }
        }
        return Array(set).sorted()
    }

    private static func firewallDomains(from state: HelperState) -> [String] {
        var set = Set<String>()
        for (owner, list) in state.activeOwners {
            if owner != "adult_block" {
                for d in list {
                    set.insert(d)
                }
            }
        }
        return Array(set).sorted()
    }
}
