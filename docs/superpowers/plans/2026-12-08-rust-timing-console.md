# RacePulse Rust Timing Console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a standalone, zero-lag Windows desktop RFID Timing Console in Rust + Tauri v2 inside `rust-timing-console/` with direct read-only `rfid.dll` FFI, 1-RFID-chip beam-symmetry alignment, bidirectional `System <-> Console` connection visibility, and 3-layer per-race SQLite WAL backup queues, without modifying any existing repository source file.

**Architecture:** Single modular-monolith Tauri v2 desktop executable (`racepulse-rust-console.exe`) where a dedicated native Rust pipeline ingests raw tag callbacks over a lock-free bounded `crossbeam_channel`, resolves crossings or sandboxed alignment metrics using dynamic preset-driven `antenna_roles`, persists per-race SQLite WAL queues + immutable NDJSON archives + online SQLite/USB mirrors, syncs HMAC-SHA256 batches to untouched `server.ts`, serves a companion browser status page via embedded `axum` (`127.0.0.1:4787`), and streams coalesced 25 Hz snapshots over `tauri::ipc::Channel` to an isolated React + Tailwind v4 UI (`rust-timing-console/ui/`).

**Tech Stack:** Rust 1.99 (`edition = "2021"`, `x86_64-pc-windows-msvc`), Tauri v2 (`tauri::ipc::Channel`), `tokio`, `crossbeam-channel`, `libloading`, `rusqlite` (`bundled` + `backup`), `reqwest`, `hmac` + `sha2`, `axum` + `tower-http`, `cpal`, `windows-sys` (DPAPI + QPC/FileTime), React 19 + TypeScript + Vite + Tailwind v4 + Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-rust-timing-console-design.md`

## Global Constraints

- **Strict Zero-Touch Isolation:** All application code, manifests, tests, and UI assets MUST live exclusively under `rust-timing-console/`. Zero modifications to `src/`, `server.ts`, `rfid-bridge/`, `rfid-station/`, or root `package.json`.
- **Target Platform & Toolchain:** Windows `x86_64-pc-windows-msvc` (matching 64-bit `rfid.dll` / `rfid_core.dll`), Rust 1.99+, Node 24+.
- **Pure Standalone Client:** Zero child-process Node supervision and zero bundled `node.exe` or `.NET Framework 4.8`.
- **Read-Only RFID Guarantee:** Only approved read/inventory/discovery symbols in `rfid.dll` may be bound; tag-mutating symbols (`write6c`, `quick_write_epc`, `lock6c`, `kill6c`) MUST NEVER be loaded or referenced.
- **Exact Timing Math:** Monotonic ticks, epoch milliseconds, and crossing deltas MUST use integer types (`i64`/`u64`); never binary floats for official race timestamps. Raw RF `phase` / `freq` remain diagnostic-only behind `experimental_phase_refinement: false`.
- **Secret Hygiene:** Store `RACEPULSE_BRIDGE_KEY` encrypted via Windows DPAPI (`CryptProtectData`); never persist plaintext secrets to JSON, never log secrets, and never return raw secrets to the WebView or Axum status routes.
- **UI & Copy Discipline:** OKLCH 60/30/10 light + dark themes matching `.impeccable.md`, 4 font sizes (`H1`, `H2`, `Body`, `Caption`), 2 weights (`semibold`, `regular`), `tabular-nums` monospace telemetry, WCAG AA contrast, zero em dashes (`U+2014`), zero dead controls, and calm-by-default anti-alarm-fatigue states.

## Review Focus

1. **Path-traversal / invalid `race_id` (`../evil`, `CON`, empty, >128 chars) or malformed hex EPC:** Must fail validation before touching the filesystem, SQLite, or HTTP sync (pinned in Task 1 & Task 4).
2. **Bounded channel overflow under extreme RF bursts (>65,536 queued callbacks):** C callback hot path must never block or panic; overflow drops must increment an atomic `dropped_raw_samples` counter surfaced in telemetry (pinned in Task 2 & Task 8).
3. **Secondary USB mirror drive unplugged or unwritable mid-race:** Layer 3 backup failure must never block Layer 1 SQLite WAL or Layer 2 NDJSON archiving; must report `2/3` backup health cleanly and recover automatically when the drive returns (pinned in Task 4).
4. **Upstream `server.ts` returns `429 Retry-After`, `503`, or switches bound `bridgeRaceId` mid-flush:** Sync worker must honor `Retry-After`/backoff without losing or dead-lettering events, and must pause delivery for Race A immediately upon race mismatch while local Race A capture continues uninterrupted (pinned in Task 6).
5. **Embedded NUL / non-UTF-8 bytes in `rfid.dll` C buffers or OS wall-clock jump (>250 ms):** FFI decoding must safely truncate at first NUL, reject non-hex cleanly inside `catch_unwind`, and clock monitor must raise `clock_drift_warning: true` without breaking monotonic QPC ordering (pinned in Task 1 & Task 2).

---

## File Structure Overview

- `rust-timing-console/src-tauri/Cargo.toml`, `build.rs`, `tauri.conf.json`, `capabilities/default.json` - Tauri v2 + Rust crate configuration and Windows permissions.
- `rust-timing-console/src-tauri/src/models.rs` - Shared serde-camelCase domain types, `AntennaZoneRole`, station presets, and strict boundary validators.
- `rust-timing-console/src-tauri/src/clock.rs` - Monotonic QPC + precise UTC filetime clock anchor and `> 250 ms` drift monitor.
- `rust-timing-console/src-tauri/src/rfid/{mod.rs,ffi.rs,simulator.rs}` - `ReaderBackend` trait, read-only `rfid.dll` `libloading` FFI with `offset_of!` layout guards, and deterministic `SimulatedReader`.
- `rust-timing-console/src-tauri/src/crossing.rs` - Dynamic-topology `CrossingWindowAggregator` (300ms/600ms, RSSI centroid, plateau/multipath diagnostics, dedupe + pre-gun clear).
- `rust-timing-console/src-tauri/src/storage/{mod.rs,backup.rs,ndjson.rs}` - Isolated per-race SQLite WAL (`queue.db`), `index.db`, append-only NDJSON archives, Timing-Console-compatible NDJSON export, online `rusqlite::backup::Backup`, USB mirror, and `manifest.sha256.json` verification.
- `rust-timing-console/src-tauri/src/alignment.rs`, `audio.rs` - Sandboxed 1-Chip Alignment Engine (2s lock, L/R symmetry, pre/post skew, topology-adaptive 3-pass grader) and lock-free `cpal` stereo audio synth.
- `rust-timing-console/src-tauri/src/secrets.rs`, `sync/{mod.rs,worker.rs}` - Windows DPAPI secret storage, HMAC-SHA256 RacePulse HTTP client, and single-bound-race sync worker.
- `rust-timing-console/src-tauri/src/status_api.rs` - Embedded `axum` server (`127.0.0.1:4787`) serving `/api/status`, `/api/status/stream` SSE, and standalone `/status` HTML companion view.
- `rust-timing-console/src-tauri/src/engine.rs`, `lib.rs`, `main.rs` - Central `TimingEngine` orchestrator and Tauri v2 commands + 25 Hz `tauri::ipc::Channel` telemetry stream.
- `rust-timing-console/ui/` - Isolated React 19 + Vite + Tailwind v4 frontend with OKLCH light/dark tokens and all 5 operator tabs plus Playwright verification suite.

---

### Task 1: Rust Crate Scaffold, Domain Models, Presets, Validators & Monotonic Clock

**Files:**
- Create: `rust-timing-console/src-tauri/Cargo.toml`
- Create: `rust-timing-console/src-tauri/build.rs`
- Create: `rust-timing-console/src-tauri/src/models.rs`
- Create: `rust-timing-console/src-tauri/src/clock.rs`
- Create: `rust-timing-console/src-tauri/src/lib.rs` (minimal module exports for initial `cargo test`)

**Interfaces:**
- Consumes: standard library, `serde`, `chrono`, `windows-sys` (Win32_System_Performance, Win32_System_SystemInformation).
- Produces:
  - `models::AntennaZoneRole` (`PreLeft | PreRight | GroundMat | PostLeft | PostRight | Unused`)
  - `models::OperatingMode` (`Standby | Test | Live`)
  - `models::StationPresetId` (`FinishLine2Port | MassStartMat4Port | FullChute8Port | Custom`)
  - `models::StationTopologyConfig` (`preset_id`, `antenna_roles: BTreeMap<u8, AntennaZoneRole>`, `antenna_powers_dbm: BTreeMap<u8, i32>`, `dedupe_ms: u64`, `window_ms: u64`, `max_window_ms: u64`, `experimental_phase_refinement: bool`)
  - `models::validate_race_id(raw: &str) -> Result<String, ValidationError>`
  - `models::validate_epc(raw: &str) -> Result<String, ValidationError>`
  - `models::validate_server_url(raw: &str) -> Result<String, ValidationError>`
  - `models::validate_tx_power_dbm(dbm: i32) -> Result<i32, ValidationError>`
  - `models::preset_topology(id: StationPresetId) -> StationTopologyConfig`
  - `clock::MonotonicClock` (`new()`, `now_sample() -> ClockSample { ticks: i64, freq: i64, utc_ms: i64, iso: String }`, `check_drift_ms(&mut self, wall_utc_ms: i64) -> DriftReport { drift_ms: i64, warning: bool }`)

- [ ] **Step 1: Scaffold `rust-timing-console/src-tauri/Cargo.toml`, `build.rs`, and minimal `lib.rs` with failing unit tests in `models.rs` and `clock.rs`**

Create `Cargo.toml` with workspace-independent dependencies (`serde`, `serde_json`, `chrono`, `thiserror`, `crossbeam-channel`, `tokio`, `rusqlite = { version = "0.32", features = ["bundled", "backup"] }`, `libloading`, `hmac`, `sha2`, `hex`, `uuid`, `reqwest`, `axum`, `tower-http`, `tokio-stream`, `cpal`, `windows-sys`, `tauri = "2"`, `tauri-build = "2"`). Write these tests first:

```rust
#[test]
fn rejects_traversal_reserved_and_oversized_race_ids() {
    for bad in ["", "  ", "../secret", "race/1", "race\\1", "CON", "nul", &"a".repeat(129)] {
        assert!(validate_race_id(bad).is_err(), "expected err for {bad:?}");
    }
    assert_eq!(validate_race_id("  cebu-21k_2026 ").unwrap(), "cebu-21k_2026");
}

#[test]
fn validates_epc_url_and_tx_power_bounds() {
    assert_eq!(validate_epc("e28011b0a503007bc7f714cb").unwrap(), "E28011B0A503007BC7F714CB");
    assert!(validate_epc("SHORT").is_err());
    assert!(validate_epc("ZZZZZZZZZZZZ").is_err());
    assert!(validate_server_url("http://127.0.0.1:3000").is_ok());
    assert!(validate_server_url("http://192.168.1.50:3000").is_ok());
    assert!(validate_server_url("https://racepulse.example.com").is_ok());
    assert!(validate_server_url("http://public.example.com").is_err());
    assert!(validate_tx_power_dbm(14).is_err());
    assert!(validate_tx_power_dbm(34).is_err());
    assert_eq!(validate_tx_power_dbm(28).unwrap(), 28);
}

#[test]
fn presets_match_racepulse_playbooks_and_disable_experimental_phase() {
    let p2 = preset_topology(StationPresetId::FinishLine2Port);
    assert_eq!(p2.dedupe_ms, 4000);
    assert_eq!(p2.antenna_roles.get(&1), Some(&AntennaZoneRole::PreLeft));
    assert_eq!(p2.antenna_roles.get(&2), Some(&AntennaZoneRole::PreRight));
    assert!(!p2.experimental_phase_refinement);

    let p4 = preset_topology(StationPresetId::MassStartMat4Port);
    assert_eq!(p4.dedupe_ms, 750);
    assert_eq!(p4.antenna_roles.get(&3), Some(&AntennaZoneRole::GroundMat));
    assert_eq!(p4.antenna_roles.get(&4), Some(&AntennaZoneRole::GroundMat));

    let p8 = preset_topology(StationPresetId::FullChute8Port);
    assert_eq!(p8.antenna_roles.get(&3), Some(&AntennaZoneRole::PostLeft));
    assert_eq!(p8.antenna_roles.get(&5), Some(&AntennaZoneRole::GroundMat));
}

#[test]
fn monotonic_clock_flags_drift_above_250ms_and_never_regresses() {
    let mut clk = MonotonicClock::from_anchor(1_000_000, 1_000_000, 1_700_000_000_000);
    let s1 = clk.sample_at_ticks(1_500_000);
    let s2 = clk.sample_at_ticks(2_000_000);
    assert_eq!(s2.utc_ms - s1.utc_ms, 500);
    let ok = clk.evaluate_drift_at(2_000_000, 1_700_000_001_100);
    assert!(!ok.warning);
    let jumped = clk.evaluate_drift_at(2_000_000, 1_700_000_001_400);
    assert!(jumped.warning);
    assert!(jumped.drift_ms.abs() > 250);
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml models clock`
Expected: FAIL (unimplemented functions / compile failure on stubs).

- [ ] **Step 3: Implement `models.rs` and `clock.rs`**

Implement strict validators (`^[a-zA-Z0-9_-]{1,128}$` plus Windows reserved names `CON|PRN|AUX|NUL|COM1..9|LPT1..9`, `^[0-9A-F]{8,128}$` uppercased, RFC1918/loopback `http://` or `https://` URL parser, `15..=33` dBm bounds), the 3 playbook presets, and integer-only QPC (`QueryPerformanceCounter` / `QueryPerformanceFrequency`) + `GetSystemTimePreciseAsFileTime` anchoring in `clock.rs` with deterministic `sample_at_ticks` / `evaluate_drift_at` test seams.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml models clock`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add rust-timing-console/src-tauri/Cargo.toml rust-timing-console/src-tauri/build.rs rust-timing-console/src-tauri/src/
git commit -m "feat(rust-console): scaffold crate, domain models, presets, and monotonic clock"
```

---

### Task 2: Read-Only `rfid.dll` FFI Contract, ABI Layout Tests & Deterministic `SimulatedReader`

**Files:**
- Create: `rust-timing-console/src-tauri/src/rfid/mod.rs`
- Create: `rust-timing-console/src-tauri/src/rfid/ffi.rs`
- Create: `rust-timing-console/src-tauri/src/rfid/simulator.rs`

**Interfaces:**
- Consumes: `models::{OperatingMode, StationTopologyConfig, validate_epc}`, `clock::MonotonicClock`.
- Produces:
  - `rfid::RawTagSample` (`epc: String`, `antenna: u8`, `rssi: i32`, `phase: i32`, `frequency: i32`, `monotonic_ticks: i64`, `monotonic_freq: i64`, `utc_ms: i64`)
  - `rfid::DiscoveredDevice` (`ip: String`, `port: i32`, `model: String`, `device_id: String`)
  - `rfid::ReaderCapabilities` (`version: String`, `antenna_count: i32`, `powers_dbm: Vec<i32>`, `temperature_c: i32`)
  - `rfid::ReaderBackend` trait (`connect`, `disconnect`, `set_work_mode`, `apply_topology`, `read_capabilities`, `start_inventory(tx: Sender<RawTagSample>, dropped: Arc<AtomicU64>)`, `stop_inventory`, `discover_devices(timeout_ms: u64)`)
  - `rfid::ffi::{AutoReadOutput, RfidDevice, NativeRfidDll, decode_c_ascii_nul, READ_ONLY_ALLOWLIST}`
  - `rfid::simulator::{SimulatedReader, SimulationProfile}` (`Burst { runner_count, reads_per_tag, duration_ms }`, `SingleChipWalk { epc, preset, lr_skew_db, multipath_peaks, shielded }`)

- [ ] **Step 1: Write failing ABI offset, NUL-safety, read-only allowlist, and simulator backpressure tests**

```rust
#[test]
fn auto_read_output_and_rfid_device_match_vup_dll_byte_offsets() {
    use std::mem::{offset_of, size_of};
    assert_eq!(offset_of!(AutoReadOutput, ant), 0);
    assert_eq!(offset_of!(AutoReadOutput, fin), 4);
    assert_eq!(offset_of!(AutoReadOutput, fin_count), 68);
    assert_eq!(offset_of!(AutoReadOutput, epc), 109);
    assert_eq!(offset_of!(AutoReadOutput, rssi), 1676);
    assert_eq!(offset_of!(AutoReadOutput, temperature), 1816);
    assert_eq!(offset_of!(AutoReadOutput, phase), 1820);
    assert_eq!(offset_of!(AutoReadOutput, freq), 1824);
    assert_eq!(size_of::<AutoReadOutput>(), 1828);

    assert_eq!(offset_of!(RfidDevice, ip), 0);
    assert_eq!(offset_of!(RfidDevice, port), 64);
    assert_eq!(offset_of!(RfidDevice, model), 68);
    assert_eq!(offset_of!(RfidDevice, id), 196);
    assert_eq!(offset_of!(RfidDevice, proto), 276);
    assert_eq!(size_of::<RfidDevice>(), 280);
}

#[test]
fn ffi_allowlist_forbids_all_tag_write_lock_and_kill_symbols() {
    for forbidden in ["write6c", "quick_write_epc", "lock6c", "kill6c"] {
        assert!(!READ_ONLY_ALLOWLIST.contains(&forbidden));
    }
}

#[test]
fn c_ascii_decoder_truncates_at_nul_and_handles_invalid_bytes_safely() {
    let buf = [b'E', b'2', b'8', b'0', 0x00, 0xFF, b'A'];
    assert_eq!(decode_c_ascii_nul(&buf), "E280");
    let invalid = [0xFF, 0xFE, b'A', 0x00];
    assert!(validate_epc(&decode_c_ascii_nul(&invalid)).is_err());
}

#[test]
fn simulated_reader_never_blocks_and_counts_drops_when_channel_is_full() {
    let (tx, _rx) = crossbeam_channel::bounded::<RawTagSample>(4);
    let dropped = Arc::new(AtomicU64::new(0));
    let mut sim = SimulatedReader::new();
    sim.emit_synthetic_burst(20, &tx, &dropped);
    assert_eq!(tx.len(), 4);
    assert_eq!(dropped.load(Ordering::Relaxed), 16);
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml rfid`
Expected: FAIL.

- [ ] **Step 3: Implement `rfid/mod.rs`, `rfid/ffi.rs`, and `rfid/simulator.rs`**

In `ffi.rs`:
- Define `#[repr(C)]` `AutoReadOutput` and `RfidDevice` with exact field order and sizes matching Section 7.1 of the spec.
- Load `rfid.dll` at runtime via `libloading::Library` (checking executable directory, then `../rfid-bridge/vendor/`, ensuring DLL search directory finds co-located `rfid_core.dll`).
- Bind ONLY the 13 symbols in `READ_ONLY_ALLOWLIST` (`connect_net`, `disconnect`, `get_ant_count`, `get_powers`, `set_powers`, `set_inventory_ants`, `set_work_mode`, `get_reader_temperature`, `get_version`, `start_listen_auto_read`, `stop_listen_auto_read`, `start_device_scan`, `stop_device_scan`, `c_free`).
- Wrap the `extern "C" fn(AutoReadOutput)` trampoline in `std::panic::catch_unwind` and push to the active `crossbeam_channel::Sender` via `try_send` (incrementing `dropped_raw_samples` on `TrySendError::Full`).
- Free `get_powers` heap allocations via `c_free` inside a RAII drop guard.
In `simulator.rs`: implement `SimulatedReader` supporting deterministic mass bursts and realistic 1-chip chute traversals (Gaussian RSSI bell curves, optional L/R dB skew, flat saturation plateau, and multipath double-peak injection).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml rfid`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add rust-timing-console/src-tauri/src/rfid/ rust-timing-console/src-tauri/src/lib.rs
git commit -m "feat(rust-console): add read-only rfid.dll FFI bindings and simulated reader"
```

---

### Task 3: Topology-Aware Crossing Window Aggregator & Dedupe Engine

**Files:**
- Create: `rust-timing-console/src-tauri/src/crossing.rs`

**Interfaces:**
- Consumes: `models::{AntennaZoneRole, StationTopologyConfig}`, `rfid::RawTagSample`.
- Produces:
  - `crossing::CrossingQuality` (`CleanPeak | PlateauDetected | MultipathSplit`)
  - `crossing::ResolvedCrossing` (`bridge_event_id: String`, `race_id: String`, `epc: String`, `antenna: u8`, `timestamp_iso: String`, `monotonic_ticks: i64`, `monotonic_freq: i64`, `clock_source: String`, `peak_rssi: i32`, `hit_count: u32`, `entry_antenna: u8`, `peak_antenna: u8`, `exit_antenna: u8`, `crossing_method: String`, `first_seen_delta_ms: i64`, `quality_flag: CrossingQuality`, `created_at_ms: i64`)
  - `crossing::CrossingWindowAggregator` (`new(topology: StationTopologyConfig)`, `update_topology(topology: StationTopologyConfig)`, `add_sample(sample: RawTagSample)`, `flush_ready(now_ticks: i64, race_id: &str) -> Vec<ResolvedCrossing>`, `flush_all(race_id: &str) -> Vec<ResolvedCrossing>`, `clear_dedupe()`)

- [ ] **Step 1: Write failing tests covering 2-port, 4-port (`ANT3/4` mat), 8-port priority, plateau/multipath flags, and pre-gun dedupe clear**

```rust
#[test]
fn four_port_mass_start_routes_ant3_to_mat_peak_not_crossfire() {
    let mut agg = CrossingWindowAggregator::new(preset_topology(StationPresetId::MassStartMat4Port));
    agg.add_sample(mk_sample("E28011B0A503007BC7F714CB", 1, -56, 100));
    agg.add_sample(mk_sample("E28011B0A503007BC7F714CB", 3, -41, 200));
    agg.add_sample(mk_sample("E28011B0A503007BC7F714CB", 2, -55, 300));
    let out = agg.flush_ready(ms_to_ticks(900), "cebu-21k");
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].crossing_method, "mat-peak");
    assert_eq!(out[0].peak_antenna, 3);
    assert_eq!(out[0].quality_flag, CrossingQuality::CleanPeak);
}

#[test]
fn eight_port_falls_back_to_pre_post_midpoint_when_mat_missed() {
    let mut agg = CrossingWindowAggregator::new(preset_topology(StationPresetId::FullChute8Port));
    agg.add_sample(mk_sample("E28011B0A503007BC7F714CB", 1, -48, 100));
    agg.add_sample(mk_sample("E28011B0A503007BC7F714CB", 3, -49, 300));
    let out = agg.flush_ready(ms_to_ticks(950), "cebu-21k");
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].crossing_method, "crossfire-midpoint");
    assert_eq!(out[0].first_seen_delta_ms, 100);
}

#[test]
fn flags_saturation_plateau_and_multipath_double_peaks() {
    let mut agg = CrossingWindowAggregator::new(preset_topology(StationPresetId::FinishLine2Port));
    // Contiguous plateau within 1 dB for > 120 ms
    for (t, rssi) in [(100, -35), (150, -35), (200, -36), (260, -35)] {
        agg.add_sample(mk_sample("E28011B00000000000000001", 1, rssi, t));
    }
    // Two maxima separated by > 4 dB valley
    for (t, rssi) in [(100, -45), (150, -54), (210, -44)] {
        agg.add_sample(mk_sample("E28011B00000000000000002", 2, rssi, t));
    }
    let out = agg.flush_ready(ms_to_ticks(950), "cebu-21k");
    let p = out.iter().find(|c| c.epc.ends_with("01")).unwrap();
    let m = out.iter().find(|c| c.epc.ends_with("02")).unwrap();
    assert_eq!(p.quality_flag, CrossingQuality::PlateauDetected);
    assert_eq!(m.quality_flag, CrossingQuality::MultipathSplit);
}

#[test]
fn dedupe_suppresses_within_window_and_clear_dedupe_resets_immediately() {
    let mut agg = CrossingWindowAggregator::new(preset_topology(StationPresetId::FinishLine2Port));
    agg.add_sample(mk_sample("E28011B0A503007BC7F714CB", 1, -45, 100));
    assert_eq!(agg.flush_ready(ms_to_ticks(800), "cebu-21k").len(), 1);
    agg.add_sample(mk_sample("E28011B0A503007BC7F714CB", 1, -45, 1500));
    assert_eq!(agg.flush_ready(ms_to_ticks(2200), "cebu-21k").len(), 0);
    agg.clear_dedupe();
    agg.add_sample(mk_sample("E28011B0A503007BC7F714CB", 1, -45, 2500));
    assert_eq!(agg.flush_ready(ms_to_ticks(3200), "cebu-21k").len(), 1);
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml crossing`
Expected: FAIL.

- [ ] **Step 3: Implement `crossing.rs`**

Implement sliding window (`window_ms` default 300 ms, hard cap `max_window_ms` 600 ms, capped at 128 samples/EPC bucket), role lookup from `topology.antenna_roles`, power-weighted RSSI centroid (`10f64.powf((rssi - peak) as f64 / 10.0)` converted strictly back to integer `i64` monotonic ticks), plateau/multipath classifier, deterministic `bridge_event_id` generation (`uuid::Uuid::new_v4()`), and per-EPC monotonic dedupe map with `clear_dedupe()`. Keep `experimental_phase_refinement` guarded off by default so official timestamps remain strictly RSSI-centroid-based.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml crossing`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add rust-timing-console/src-tauri/src/crossing.rs rust-timing-console/src-tauri/src/lib.rs
git commit -m "feat(rust-console): add topology-aware crossing window aggregator and dedupe"
```

---

### Task 4: Per-Race Isolated SQLite WAL Storage, 3-Layer Backups & SHA-256 Verifier

**Files:**
- Create: `rust-timing-console/src-tauri/src/storage/mod.rs`
- Create: `rust-timing-console/src-tauri/src/storage/backup.rs`
- Create: `rust-timing-console/src-tauri/src/storage/ndjson.rs`

**Interfaces:**
- Consumes: `models::{validate_race_id, StationTopologyConfig}`, `rfid::RawTagSample`, `crossing::ResolvedCrossing`.
- Produces:
  - `storage::RaceRegistryEntry` (`race_id: String`, `label: String`, `created_at_ms: i64`, `last_activity_ms: i64`)
  - `storage::PerRaceQueueCounts` (`race_id: String`, `label: String`, `pending_count: u64`, `delivered_count: u64`, `dead_letter_count: u64`, `archived_raw_count: u64`, `backup_copies_count: u8`, `backup_target_count: u8`, `last_snapshot_at_ms: Option<i64>`, `mirror_status: String`)
  - `storage::StorageManager` (`open(base_dir: PathBuf)`, `ensure_race(race_id: &str, label: &str) -> Result<RaceRegistryEntry>`, `list_races() -> Result<Vec<PerRaceQueueCounts>>`, `append_raw_samples(race_id: &str, samples: &[RawTagSample]) -> Result<usize>`, `insert_crossings_batch(race_id: &str, crossings: &[ResolvedCrossing]) -> Result<usize>`, `fetch_pending_batch(race_id: &str, limit: usize) -> Result<Vec<ResolvedCrossing>>`, `mark_delivered(race_id: &str, acks: &[(String, Option<i64>)], now_ms: i64) -> Result<usize>`, `mark_dead_letter(race_id: &str, ids: &[String], status: u16, err: &str) -> Result<usize>`, `resync_time_window(race_id: &str, start_ms: i64, end_ms: i64) -> Result<usize>`, `export_timing_console_ndjson(race_id: &str, start_ms: Option<i64>, end_ms: Option<i64>, dest: &Path) -> Result<usize>`, `run_race_backup_snapshot(race_id: &str, mirror_dir: Option<&Path>) -> Result<BackupSnapshotReport>`, `verify_race_backup_hashes(race_id: &str, mirror_dir: Option<&Path>) -> Result<HashVerificationReport>`)

- [ ] **Step 1: Write failing tests for per-race isolation, idempotent `UNIQUE(bridge_event_id)`, window resync, NDJSON export, online backup, SHA-256 tamper detection, and unwritable USB mirror resilience**

```rust
#[test]
fn isolates_per_race_queues_and_deduplicates_bridge_event_id() {
    let dir = tempfile_dir("storage_iso");
    let mut sm = StorageManager::open(dir.clone()).unwrap();
    sm.ensure_race("cebu-21k", "Cebu 21K").unwrap();
    sm.ensure_race("cebu-10k", "Cebu 10K").unwrap();
    let c1 = mk_crossing("evt-1", "cebu-21k", 1_700_000_001_000);
    let c2 = mk_crossing("evt-2", "cebu-10k", 1_700_000_002_000);
    assert_eq!(sm.insert_crossings_batch("cebu-21k", &[c1.clone(), c1.clone()]).unwrap(), 1);
    assert_eq!(sm.insert_crossings_batch("cebu-10k", &[c2]).unwrap(), 1);

    let races = sm.list_races().unwrap();
    let r21 = races.iter().find(|r| r.race_id == "cebu-21k").unwrap();
    let r10 = races.iter().find(|r| r.race_id == "cebu-10k").unwrap();
    assert_eq!(r21.pending_count, 1);
    assert_eq!(r10.pending_count, 1);
    assert!(sm.ensure_race("../escape", "Bad").is_err());
}

#[test]
fn online_backup_and_sha256_verify_detect_tampering_and_survive_missing_usb_mirror() {
    let dir = tempfile_dir("storage_backup");
    let mirror = tempfile_dir("usb_mirror");
    let mut sm = StorageManager::open(dir.clone()).unwrap();
    sm.ensure_race("cebu-21k", "Cebu 21K").unwrap();
    sm.insert_crossings_batch("cebu-21k", &[mk_crossing("evt-1", "cebu-21k", 1_700_000_001_000)]).unwrap();

    let rep = sm.run_race_backup_snapshot("cebu-21k", Some(&mirror)).unwrap();
    assert_eq!(rep.copies_synced, 3);
    assert!(sm.verify_race_backup_hashes("cebu-21k", Some(&mirror)).unwrap().all_valid);

    // Tamper with snapshot and confirm SHA-256 catches it
    std::fs::write(&rep.primary_snapshot_path, b"corrupted").unwrap();
    assert!(!sm.verify_race_backup_hashes("cebu-21k", Some(&mirror)).unwrap().all_valid);

    // Unreachable mirror path degrades gracefully to 2/3 without failing Layer 1/2
    let bad_mirror = dir.join("nonexistent_parent").join("missing_usb_drive");
    let degraded = sm.run_race_backup_snapshot("cebu-21k", Some(&bad_mirror)).unwrap();
    assert_eq!(degraded.copies_synced, 2);
    assert!(degraded.mirror_error.is_some());
}

#[test]
fn resync_window_requeues_original_ids_and_ndjson_export_matches_timing_console_fields() {
    let dir = tempfile_dir("storage_replay");
    let mut sm = StorageManager::open(dir.clone()).unwrap();
    sm.ensure_race("cebu-21k", "Cebu 21K").unwrap();
    sm.insert_crossings_batch("cebu-21k", &[
        mk_crossing("evt-a", "cebu-21k", 1_000),
        mk_crossing("evt-b", "cebu-21k", 5_000),
    ]).unwrap();
    sm.mark_delivered("cebu-21k", &[("evt-a".into(), Some(10)), ("evt-b".into(), Some(11))], 6_000).unwrap();

    let requeued = sm.resync_time_window("cebu-21k", 900, 2_000).unwrap();
    assert_eq!(requeued, 1);
    let pending = sm.fetch_pending_batch("cebu-21k", 10).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].bridge_event_id, "evt-a");

    let out = dir.join("export.ndjson");
    assert_eq!(sm.export_timing_console_ndjson("cebu-21k", None, None, &out).unwrap(), 2);
    let line = std::fs::read_to_string(&out).unwrap().lines().next().unwrap().to_string();
    let v: serde_json::Value = serde_json::from_str(&line).unwrap();
    assert!(v.get("id").is_some() && v.get("epc").is_some() && v.get("timestamp").is_some());
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml storage`
Expected: FAIL.

- [ ] **Step 3: Implement `storage/mod.rs`, `storage/backup.rs`, and `storage/ndjson.rs`**

Use `rusqlite::Connection::pragma_update(None, "journal_mode", "WAL")` + `synchronous=NORMAL` + `busy_timeout=5000` (verified via Context7 `/rusqlite/rusqlite`), parameterized SQL exclusively, `rusqlite::backup::Backup::new(&src, &mut dst)?.run_to_completion(64, Duration::from_millis(5), None)` for online Layer 3 snapshots, SHA-256 manifest writes via atomic temp-file rename, and per-race append-only NDJSON writers under `data/races/<race_id>/archive/`. Never touch legacy `%LOCALAPPDATA%\RacePulseRfidBridge\`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml storage`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add rust-timing-console/src-tauri/src/storage/ rust-timing-console/src-tauri/src/lib.rs
git commit -m "feat(rust-console): add isolated per-race SQLite WAL queues and 3-layer backups"
```

---

### Task 5: Sandboxed 1-Chip Alignment Engine & Lock-Free Stereo Audio Synth

**Files:**
- Create: `rust-timing-console/src-tauri/src/alignment.rs`
- Create: `rust-timing-console/src-tauri/src/audio.rs`

**Interfaces:**
- Consumes: `models::{AntennaZoneRole, StationTopologyConfig, validate_epc}`, `rfid::RawTagSample`.
- Produces:
  - `alignment::SymmetryRating` (`Balanced | Skewed | CheckHardware | InsufficientData`)
  - `alignment::PassChecklistState` (`walk_passed: bool`, `jog_passed: bool`, `shielded_passed: bool`, `expected_sequence_label: String`, `verdict: String`, `advice: Vec<String>`)
  - `alignment::AlignmentSnapshot` (`locked_epc: Option<String>`, `capturing_lock: bool`, `antennas: Vec<AntennaAlignmentMetric>`, `lr_balance_db: Option<i32>`, `lr_rating: SymmetryRating`, `pre_post_skew_ms: Option<i64>`, `multipath_warning: bool`, `plateau_warning: bool`, `checklist: PassChecklistState`, `recent_samples: Vec<AlignmentPlotPoint>`)
  - `alignment::AlignmentEngine` (`new(topology)`, `update_topology(topology)`, `start_strongest_lock(now_ms: i64)`, `set_locked_epc(epc: Option<String>)`, `reset_session()`, `ingest(sample: &RawTagSample) -> Option<AudioCue>`, `snapshot(now_ms: i64) -> AlignmentSnapshot`)
  - `audio::AudioCue` (`antenna: u8`, `role: AntennaZoneRole`, `rssi: i32`)
  - `audio::AudioConfig` (`master_muted: bool`, `volume: f32`, `solo_antenna: Option<u8>`, `muted_antennas: Vec<u8>`)
  - `audio::StereoAudioEngine` (`new_or_noop()`, `trigger(cue: AudioCue)`, `update_config(cfg: AudioConfig)`, `pan_for_role(role: AntennaZoneRole) -> f32`)

- [ ] **Step 1: Write failing tests for 2s chip lock, stray-EPC filtering, L/R symmetry grading, topology-adaptive 3-pass checklist, and audio stereo panning**

```rust
#[test]
fn strongest_chip_lock_selects_highest_rssi_and_ignores_stray_chips() {
    let mut eng = AlignmentEngine::new(preset_topology(StationPresetId::FullChute8Port));
    eng.start_strongest_lock(1_000);
    eng.ingest(&mk_sample("E28011B00000000000000001", 1, -68, 1_200));
    eng.ingest(&mk_sample("E28011B00000000000000002", 5, -42, 1_500));
    let snap = eng.snapshot(3_100);
    assert_eq!(snap.locked_epc.as_deref(), Some("E28011B00000000000000002"));

    // Stray chip after lock must not trigger cue or mutate antenna hits
    assert!(eng.ingest(&mk_sample("E28011B00000000000000001", 1, -40, 3_500)).is_none());
    assert!(eng.ingest(&mk_sample("E28011B00000000000000002", 1, -48, 3_600)).is_some());
}

#[test]
fn evaluates_lr_beam_symmetry_and_adapts_3_pass_checklist_for_2port_and_4port() {
    let mut eng2 = AlignmentEngine::new(preset_topology(StationPresetId::FinishLine2Port));
    eng2.set_locked_epc(Some("E28011B00000000000000002".into())).unwrap();
    eng2.ingest(&mk_sample("E28011B00000000000000002", 1, -46, 1_000));
    eng2.ingest(&mk_sample("E28011B00000000000000002", 2, -57, 1_100));
    let snap = eng2.snapshot(1_200);
    assert_eq!(snap.lr_rating, SymmetryRating::CheckHardware);
    assert!(!snap.checklist.advice.is_empty());

    // Re-balanced L/R passes Walk on 2-port without requiring mat/post
    eng2.reset_session();
    eng2.set_locked_epc(Some("E28011B00000000000000002".into())).unwrap();
    eng2.ingest(&mk_sample("E28011B00000000000000002", 1, -46, 2_000));
    eng2.ingest(&mk_sample("E28011B00000000000000002", 2, -48, 2_080));
    let snap2 = eng2.snapshot(2_200);
    assert_eq!(snap2.lr_rating, SymmetryRating::Balanced);
    assert!(snap2.checklist.walk_passed);
}

#[test]
fn stereo_pan_maps_left_center_right_and_honors_solo_mute() {
    assert_eq!(StereoAudioEngine::pan_for_role(AntennaZoneRole::PreLeft), -0.75);
    assert_eq!(StereoAudioEngine::pan_for_role(AntennaZoneRole::GroundMat), 0.0);
    assert_eq!(StereoAudioEngine::pan_for_role(AntennaZoneRole::PostRight), 0.75);
    let cfg = AudioConfig { master_muted: false, volume: 0.7, solo_antenna: Some(2), muted_antennas: vec![] };
    assert!(!cfg.allows_antenna(1));
    assert!(cfg.allows_antenna(2));
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml alignment audio`
Expected: FAIL.

- [ ] **Step 3: Implement `alignment.rs` and `audio.rs`**

In `alignment.rs`: keep 100% in-memory sandboxed state (zero database handles), implement 2-second strongest-RSSI capture, L/R balance (`<=4 dB` Balanced, `5..=8 dB` Skewed, `>8 dB` CheckHardware with antenna-specific fix advice), pre/post timing skew, raw phase/frequency channel telemetry, plateau/multipath warnings, and adaptive 3-pass grading (`Walk`, `Jog >= 3 hits in 300ms`, `Body-Shielded` pass mode).
In `audio.rs`: implement lock-free `cpal` stereo output stream (`F32` / `I16` fallback + explicit `stream.play()?`, verified via Context7 `/rustaudio/cpal`) fed by an atomic/lock-free voice queue; degrade gracefully to a no-op stub on headless CI hosts without an audio output device.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml alignment audio`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add rust-timing-console/src-tauri/src/alignment.rs rust-timing-console/src-tauri/src/audio.rs rust-timing-console/src-tauri/src/lib.rs
git commit -m "feat(rust-console): add sandboxed 1-chip alignment engine and stereo audio synth"
```

---

### Task 6: DPAPI Secret Store, HMAC-SHA256 RacePulse Client & Single-Bound-Race Sync Worker

**Files:**
- Create: `rust-timing-console/src-tauri/src/secrets.rs`
- Create: `rust-timing-console/src-tauri/src/sync/mod.rs`
- Create: `rust-timing-console/src-tauri/src/sync/worker.rs`

**Interfaces:**
- Consumes: `models::validate_server_url`, `storage::StorageManager`, `crossing::ResolvedCrossing`.
- Produces:
  - `secrets::SecretStore` (`save_bridge_key(path: &Path, key: &str) -> Result<String /* masked fingerprint */>`, `load_bridge_key(path: &Path) -> Result<Option<String>>`, `mask_fingerprint(key: &str) -> String`)
  - `sync::sign_bridge_request(secret: &str, ts_unix: i64, nonce: &str, raw_body: &str) -> String`
  - `sync::ServerHealthResponse`, `sync::ServerRaceSummary`, `sync::BatchDeliveryOutcome`
  - `sync::SystemLinkSnapshot` (`server_url`, `reachable`, `hmac_verified`, `last_rtt_ms`, `p95_rtt_ms`, `server_bound_race_id`, `server_race_name`, `server_checkpoint`, `race_match_state`, `last_acked_event_id`, `last_acked_server_seq`, `last_acked_at_ms`, `hub_rfid_events_total`, `hub_chip_reads_total`, `last_error`)
  - `sync::RacePulseClient` (`probe_health`, `fetch_race_summary`, `post_crossings_batch`, `post_test_chip_event`)
  - `sync::worker::SyncWorker` (async Tokio task polling health/summary + flushing pending batches strictly when `server_bound_race_id == target_race_id`, honoring `429 Retry-After` and `5xx` backoff)

- [ ] **Step 1: Write failing tests for DPAPI round-trip + masking, HMAC-SHA256 parity with `server.ts`, `429 Retry-After` / `503` backoff, and single-bound-race mismatch guard**

```rust
#[test]
fn dpapi_secret_round_trips_and_never_stores_plaintext() {
    let path = tempfile_dir("dpapi_test").join("secret.dpapi");
    let raw_key = "0123456789abcdef0123456789abcdef_secret_test_key";
    let fp = SecretStore::save_bridge_key(&path, raw_key).unwrap();
    assert_eq!(fp, "••••_key");
    let on_disk = std::fs::read(&path).unwrap();
    assert!(!String::from_utf8_lossy(&on_disk).contains("secret_test_key"));
    assert_eq!(SecretStore::load_bridge_key(&path).unwrap().as_deref(), Some(raw_key));
}

#[test]
fn hmac_signature_matches_racepulse_server_ts_contract() {
    // Exact contract from rfid-bridge/RfidBridgeService.cs:1769: "{ts}.{nonce}.{payload}"
    let sig = sign_bridge_request("test-secret-key-at-least-32-chars!!", 1700000000, "abc123", r#"{"events":[]}"#);
    assert_eq!(sig.len(), 64);
    assert!(sig.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    // Recompute independently via hmac::Hmac<Sha256> to assert exact lowercase hex digest
    assert_eq!(sig, expected_hmac_hex("test-secret-key-at-least-32-chars!!", "1700000000.abc123.{\"events\":[]}"));
}

#[tokio::test]
async fn sync_worker_pauses_on_race_mismatch_and_honors_429_retry_after() {
    // Spawn local axum mock mimicking server.ts /api/health, /api/bridge/race-summary, /api/rfid-events/batch
    let mock = MockRacePulseServer::start().await;
    mock.set_bound_race("cebu-10k"); // mismatch vs local cebu-21k
    let outcome = run_single_sync_tick(&mock.url(), "cebu-21k", &mut storage).await;
    assert_eq!(outcome.race_match_state, RaceMatchState::Mismatch);
    assert_eq!(storage.fetch_pending_batch("cebu-21k", 10).unwrap().len(), 1);

    // Match race, return 429 Retry-After: 2 -> stays pending, zero dead-letter
    mock.set_bound_race("cebu-21k");
    mock.queue_batch_status(429, Some(2));
    let outcome_429 = run_single_sync_tick(&mock.url(), "cebu-21k", &mut storage).await;
    assert_eq!(outcome_429.retry_after_secs, Some(2));
    assert_eq!(storage.fetch_pending_batch("cebu-21k", 10).unwrap().len(), 1);

    // Next attempt returns 201 with echoed serverSeq -> marked delivered and ACK recorded
    mock.queue_batch_ack(412);
    let outcome_ok = run_single_sync_tick(&mock.url(), "cebu-21k", &mut storage).await;
    assert_eq!(outcome_ok.last_acked_server_seq, Some(412));
    assert_eq!(storage.fetch_pending_batch("cebu-21k", 10).unwrap().len(), 0);
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml secrets sync`
Expected: FAIL.

- [ ] **Step 3: Implement `secrets.rs`, `sync/mod.rs`, and `sync/worker.rs`**

In `secrets.rs`: call Win32 `CryptProtectData` / `CryptUnprotectData` (`windows-sys` `Win32_Security_Cryptography`) with `CRYPTPROTECT_UI_FORBIDDEN`, freeing returned buffers via `LocalFree`, plus atomic file write. Never log or expose the loaded key outside `sync::RacePulseClient`.
In `sync/`: implement `reqwest::Client` with `no_proxy()` for loopback/RFC1918 targets, exact HMAC headers (`X-RacePulse-Bridge-Timestamp`, `X-RacePulse-Bridge-Nonce`, `X-RacePulse-Bridge-Signature`), `POST /api/rfid-events/batch` (max 500 events/request) parsing echoed `id` + `serverSeq` per event, strict `429 Retry-After` and `5xx` exponential backoff + jitter, `400/409` quarantine to `dead_letter`, and single-bound-race guard checking `server_summary.raceId == local_race_id`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml secrets sync`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add rust-timing-console/src-tauri/src/secrets.rs rust-timing-console/src-tauri/src/sync/ rust-timing-console/src-tauri/src/lib.rs
git commit -m "feat(rust-console): add DPAPI secrets, HMAC client, and single-bound-race sync worker"
```

---

### Task 7: Embedded `axum` Bidirectional Status Server & Companion Browser View

**Files:**
- Create: `rust-timing-console/src-tauri/src/status_api.rs`

**Interfaces:**
- Consumes: `sync::SystemLinkSnapshot`, `storage::PerRaceQueueCounts`, `models::OperatingMode`.
- Produces:
  - `status_api::BidirectionalStatusSnapshot` (`mode`, `active_local_race_id`, `reader_status`, `console_to_system`, `system_to_console`, `per_race_queues`, `companion_subscribers: usize`, `clock_drift_ms: i64`, `clock_drift_warning: bool`, `updated_at_ms: i64`)
  - `status_api::StatusServerHandle` (`start(bind_addr: SocketAddr, state_rx: watch::Receiver<BidirectionalStatusSnapshot>, subscribers: Arc<AtomicUsize>) -> Result<Self>`, `addr(&self) -> SocketAddr`, `shutdown(self)`)

- [ ] **Step 1: Write failing integration tests for `GET /api/status`, `GET /api/status/stream` SSE, `GET /status` HTML companion page, subscriber counter, and strict localhost CORS / secret redaction**

```rust
#[tokio::test]
async fn status_api_serves_bidirectional_json_sse_html_and_strict_cors() {
    let (tx, rx) = tokio::sync::watch::channel(sample_status_snapshot());
    let subs = Arc::new(AtomicUsize::new(0));
    let handle = StatusServerHandle::start("127.0.0.1:0".parse().unwrap(), rx, subs.clone()).await.unwrap();
    let base = format!("http://{}", handle.addr());

    let client = reqwest::Client::new();
    let res = client.get(format!("{base}/api/status")).header("Origin", "http://localhost:3000").send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers().get("access-control-allow-origin").unwrap(), "http://localhost:3000");
    let body = res.text().await.unwrap();
    assert!(body.contains("consoleToSystem") && body.contains("systemToConsole"));
    assert!(!body.contains("bridgeKey") && !body.contains("secret"));

    // Untrusted origin must NOT receive CORS allow header
    let bad = client.get(format!("{base}/api/status")).header("Origin", "https://evil.example").send().await.unwrap();
    assert!(bad.headers().get("access-control-allow-origin").is_none());

    // Standalone companion page serves HTML referencing /api/status/stream
    let html = client.get(format!("{base}/status")).send().await.unwrap().text().await.unwrap();
    assert!(html.contains("/api/status/stream") && html.contains("RacePulse"));

    // SSE stream increments subscriber count and delivers updated snapshot
    let mut sse = client.get(format!("{base}/api/status/stream")).send().await.unwrap();
    let first_chunk = sse.chunk().await.unwrap().unwrap();
    assert!(String::from_utf8_lossy(&first_chunk).contains("event: status"));
    assert_eq!(subs.load(Ordering::Relaxed), 1);
    drop(tx);
    handle.shutdown();
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml status_api`
Expected: FAIL.

- [ ] **Step 3: Implement `status_api.rs`**

Build an `axum::Router` (verified via Context7 `/tokio-rs/axum`) bound to `127.0.0.1:4787` (or ephemeral `:0` in tests) with read-only `GET /api/status`, `GET /api/status/stream` (`axum::response::Sse` + `KeepAlive::new().interval(Duration::from_secs(15))` + RAII subscriber decrement guard), `GET /status` (clean, self-contained HTML/CSS/JS companion page using OKLCH light/dark tokens and zero em dashes), and strict CORS middleware allowing only `http://localhost:*` and `http://127.0.0.1:*`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml status_api`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add rust-timing-console/src-tauri/src/status_api.rs rust-timing-console/src-tauri/src/lib.rs
git commit -m "feat(rust-console): add embedded axum bidirectional status API and companion HTML view"
```

---

### Task 8: Central `TimingEngine`, 2,000 tags/s Burst Stress Test & Tauri v2 IPC Commands/Channels

**Files:**
- Create: `rust-timing-console/src-tauri/src/engine.rs`
- Modify: `rust-timing-console/src-tauri/src/lib.rs`
- Create: `rust-timing-console/src-tauri/src/main.rs`
- Create: `rust-timing-console/src-tauri/tauri.conf.json`
- Create: `rust-timing-console/src-tauri/capabilities/default.json`
- Create: `rust-timing-console/src-tauri/icons/icon.ico` and `icon.png` (generated read-only from `public/assets/racepulse-mark-192.png`)

**Interfaces:**
- Consumes: `rfid::ReaderBackend`, `crossing::CrossingWindowAggregator`, `alignment::AlignmentEngine`, `audio::StereoAudioEngine`, `storage::StorageManager`, `sync::worker::SyncWorker`, `secrets::SecretStore`, `status_api::StatusServerHandle`.
- Produces:
  - `engine::TelemetrySnapshot` (coalesced 25 Hz struct streamed over `tauri::ipc::Channel<TelemetrySnapshot>`: `status: BidirectionalStatusSnapshot`, `recent_crossings: Vec<ResolvedCrossing>`, `chute_pulses: Vec<AntennaPulseMetric>`, `alignment: AlignmentSnapshot`, `dropped_raw_samples: u64`, `raw_reads_per_sec: u32`, `config: PublicConsoleConfig`)
  - Tauri v2 `#[tauri::command]` surface registered in `lib.rs`:
    - `subscribe_telemetry(on_event: tauri::ipc::Channel<TelemetrySnapshot>)`
    - `get_snapshot() -> TelemetrySnapshot`
    - `set_operating_mode(mode: OperatingMode)`
    - `select_local_race(race_id: String)` / `create_local_race(race_id: String, label: String)` / `sync_active_race_from_system()`
    - `clear_pre_gun_dedupe()`
    - `connect_reader(ip: String, port: i32, use_simulator: bool)` / `disconnect_reader()` / `scan_lan_readers()` / `check_host_ethernet()`
    - `save_system_config(server_url: String, bridge_key: Option<String>)` / `test_system_handshake()`
    - `apply_station_topology(topology: StationTopologyConfig)`
    - `alignment_lock_strongest()` / `alignment_set_epc(epc: Option<String>)` / `alignment_reset()` / `alignment_set_audio(cfg: AudioConfig)` / `alignment_trigger_sim_pass(kind: String)`
    - `backup_set_mirror_dir(path: Option<String>)` / `backup_flush_race(race_id: String)` / `backup_resync_window(race_id: String, start_ms: i64, end_ms: i64)` / `backup_export_ndjson(race_id: String, dest_path: String)` / `backup_snapshot_now(race_id: String)` / `backup_verify_hashes(race_id: String)`

- [ ] **Step 1: Write failing burst-stress (2,000 raw tags/s) and Test-mode zero-write isolation tests in `engine.rs`**

```rust
#[tokio::test]
async fn engine_handles_2000_tags_per_sec_burst_with_zero_drops_and_bounded_ring() {
    let dir = tempfile_dir("engine_burst");
    let engine = TimingEngine::new_for_test(dir).await;
    engine.create_local_race("burst-21k", "Burst Test 21K").await.unwrap();
    engine.set_operating_mode(OperatingMode::Live).await.unwrap();
    engine.run_simulated_burst(200, 10, 1_000).await.unwrap(); // 2,000 raw samples across 200 distinct EPCs in 1s

    let snap = engine.snapshot().await;
    assert_eq!(snap.dropped_raw_samples, 0);
    assert!(snap.recent_crossings.len() <= 200);
    let race = snap.status.per_race_queues.iter().find(|r| r.race_id == "burst-21k").unwrap();
    assert_eq!(race.pending_count, 200);
    assert_eq!(race.archived_raw_count, 2_000);
}

#[tokio::test]
async fn test_mode_alignment_never_writes_to_live_race_queue_or_archive() {
    let dir = tempfile_dir("engine_sandbox");
    let engine = TimingEngine::new_for_test(dir).await;
    engine.create_local_race("live-21k", "Live 21K").await.unwrap();
    engine.set_operating_mode(OperatingMode::Test).await.unwrap();
    engine.alignment_set_epc(Some("E28011B0A503007BC7F714CB".into())).await.unwrap();
    engine.trigger_simulated_alignment_pass("walk").await.unwrap();

    let snap = engine.snapshot().await;
    let race = snap.status.per_race_queues.iter().find(|r| r.race_id == "live-21k").unwrap();
    assert_eq!(race.pending_count, 0);
    assert_eq!(race.archived_raw_count, 0);
    assert!(snap.alignment.checklist.walk_passed);
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml engine`
Expected: FAIL.

- [ ] **Step 3: Implement `engine.rs`, wire `lib.rs` + `main.rs`, and add `tauri.conf.json` + `capabilities/default.json`**

Wire the reader thread -> `crossbeam_channel::bounded(65_536)` -> dedicated ingest/physics thread (flushing SQLite WAL batches every 40 ms / 100 crossings) -> Tokio sync worker + `axum` status API -> 25 Hz coalesced `tauri::ipc::Channel` broadcaster (verified via Context7 `/tauri-apps/tauri-docs`). Include a lightweight Windows NIC adapter check (`ipconfig` / Win32 adapter IP inspection) to verify `192.168.0.x` on Ethernet for Easy Setup. Copy `public/assets/racepulse-mark-192.png` read-only into `rust-timing-console/src-tauri/icons/` for Tauri window icons.

- [ ] **Step 4: Run full Rust test suite and check compilation**

Run: `cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml`
Expected: PASS (all unit + integration + 2,000 tags/s burst stress tests green, 0 failures).

- [ ] **Step 5: Commit**

```bash
git add rust-timing-console/src-tauri/
git commit -m "feat(rust-console): wire TimingEngine, burst stress tests, and Tauri v2 IPC commands"
```

---

### Task 9: Isolated UI Foundation, OKLCH Light/Dark Theme, App Shell & Tab 1 (Live Timing)

**Files:**
- Create: `rust-timing-console/ui/package.json`
- Create: `rust-timing-console/ui/tsconfig.json`
- Create: `rust-timing-console/ui/vite.config.ts`
- Create: `rust-timing-console/ui/index.html`
- Create: `rust-timing-console/ui/src/styles/tokens.css`
- Create: `rust-timing-console/ui/src/types/console.ts`
- Create: `rust-timing-console/ui/src/lib/tauriBridge.ts`
- Create: `rust-timing-console/ui/src/main.tsx`
- Create: `rust-timing-console/ui/src/App.tsx`
- Create: `rust-timing-console/ui/src/components/LiveTimingTab.tsx`

**Interfaces:**
- Consumes: Tauri v2 IPC commands + `Channel<TelemetrySnapshot>` from Task 8 (`@tauri-apps/api/core`), plus an automatic browser-preview fallback (`createBrowserPreviewAdapter()`) when opened outside Tauri WebView for Playwright visual verification.
- Produces:
  - OKLCH 60/30/10 CSS custom properties for Dark (default) and Daylight Light modes, 4 font sizes (`24px`, `16px`, `14px`, `12px`), 2 weights (`600`, `400`), `tabular-nums` monospace utilities, `prefers-reduced-motion` support.
  - Persistent header (`RacePulse` mark, Mode switcher `Standby / Test / Live` with branded confirmation when switching to/from `Live`, quiet traffic-light pills for Reader/System/Backups, Theme toggle, and **Local Race Selector** + `+ New Race` + `Sync from System`).
  - Left 5-tab navigation rail (`F1-F5` keyboard shortcuts) and `LiveTimingTab` (Active Race summary card, `Clear Dedupe (Pre-Gun)` button, compact topology-aware Chute Pulse Strip, and virtualized/capped 200-row Live Crossing Feed).

- [ ] **Step 1: Scaffold `rust-timing-console/ui/package.json` (`react`, `react-dom`, `lucide-react`, `@tauri-apps/api`, `tailwindcss`, `@tailwindcss/vite`, `vite`, `typescript`, `vitest`) and write failing Vitest unit tests for `tauriBridge.ts` mode-switch & preview fallback**

```ts
import { describe, expect, it } from 'vitest';
import { createConsoleClient } from '../src/lib/tauriBridge';

describe('tauriBridge browser preview client', () => {
  it('switches local race, clears dedupe, and streams simulated crossings without Tauri runtime', async () => {
    const client = createConsoleClient({ forcePreview: true });
    await client.createLocalRace('cebu-21k', 'Cebu 21K');
    await client.setOperatingMode('live');
    const snap = await client.getSnapshot();
    expect(snap.status.activeLocalRaceId).toBe('cebu-21k');
    expect(snap.status.mode).toBe('live');
  });
});
```

- [ ] **Step 2: Install UI dependencies inside `rust-timing-console/ui` and run test to confirm failure**

Run: `npm --prefix rust-timing-console/ui install && npm --prefix rust-timing-console/ui test`
Expected: FAIL (`tauriBridge` not implemented).

- [ ] **Step 3: Implement `tokens.css`, `console.ts`, `tauriBridge.ts`, `App.tsx`, and `LiveTimingTab.tsx`**

Follow `.impeccable.md` and `AGENTS.md`: calm-by-default visual restraint, high-contrast WCAG AA OKLCH surfaces in both Dark and Light modes, zero em dashes (`U+2014`), zero dead buttons, semantic `<button>`/`<label>`/`aria-live` accessibility, and clean 4px/8px rhythm.

- [ ] **Step 4: Run Vitest, TypeScript lint, and Vite production build**

Run: `npm --prefix rust-timing-console/ui test && npm --prefix rust-timing-console/ui run lint && npm --prefix rust-timing-console/ui run build`
Expected: PASS (exit code 0).

- [ ] **Step 5: Commit**

```bash
git add rust-timing-console/ui/
git commit -m "feat(rust-console): add isolated UI shell, OKLCH themes, local race bar, and Live Timing tab"
```

---

### Task 10: Operator Tabs 2-5 (1-Chip Alignment, Connection Status, Race Backups & Easy Setup)

**Files:**
- Create: `rust-timing-console/ui/src/lib/viewModels.ts`
- Create: `rust-timing-console/ui/src/components/AlignmentTab.tsx`
- Create: `rust-timing-console/ui/src/components/ConnectionStatusTab.tsx`
- Create: `rust-timing-console/ui/src/components/RaceBackupsTab.tsx`
- Create: `rust-timing-console/ui/src/components/EasySetupTab.tsx`
- Modify: `rust-timing-console/ui/src/App.tsx` (wire all 5 tabs cleanly)
- Create: `rust-timing-console/ui/tests/tabs-logic.test.ts`

**Interfaces:**
- Consumes: `TelemetrySnapshot` and `ConsoleClient` from Task 9 (`tauriBridge.ts`).
- Produces:
  - `AlignmentTab`: Sandboxed banner, 1-Chip Lock bar (`Lock Strongest 2s`, manual hex input, `Unlock`, `Reset`), interactive topology-aware SVG Chute Map (dynamically rendering 2-port / 4-port / 8-port / Custom zones from `config.topology.antennaRoles`), Beam Symmetry Meter (`L/R dB` + `Pre/Post ms` + multipath/plateau callouts + raw phase/freq channel readout), live Canvas RSSI sparkline, Stereo Audio Mixer (master volume/mute + per-antenna Solo/Mute), and adaptive 3-Pass Verification checklist (`Walk`, `Jog`, `Body-Shielded`) with simulated-pass buttons when in Simulator mode.
  - `ConnectionStatusTab`: Visual 3-node bidirectional topology (`VF-787P Reader <-> Rust Console <-> RacePulse System`), separate **Console -> System (Outbound)** and **System -> Console (Confirmed Receipt)** cards showing echoed `lastAckedServerSeq`, `raceMatchState`, RTT sparkline, labeled **Server Hub Totals**, companion subscriber count, `Test Full Round-Trip Ping`, and `Open Companion Status Page (http://127.0.0.1:4787/status)`.
  - `RaceBackupsTab`: Mirror folder / USB drive selector + auto-snapshot toggle, per-race isolated queue count table (`Race ID`, `Pending`, `Delivered`, `Archived Raw`, `Dead-Letter`, `Backup Copies 3/3`), and selected-race actions (`Flush Pending`, `Idempotent Resync Window` with time-range inputs, `Export NDJSON (Timing Console)`, `Backup Snapshot Now`, `Verify SHA-256 Checksums`).
  - `EasySetupTab`: Guided 3-step wizard: Step 1 Reader LAN Scan + Ethernet `192.168.0.x` check + Simulator toggle; Step 2 RacePulse Auto-Detect + masked DPAPI Bridge Key save + Handshake test; Step 3 Topology Preset picker (`2-Port`, `4-Port Mass Start + Mat`, `8-Port Full Chute`, `Custom`) + per-antenna role & TX power (15-33 dBm) editor.

- [ ] **Step 1: Write failing Vitest unit tests for topology rendering, race-mismatch badge state, and per-race queue summaries in `tabs-logic.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { formatSymmetryBadge, summarizeRaceBackups, resolveBidirectionalState } from '../src/lib/viewModels';

describe('console tab view models', () => {
  it('grades L/R beam symmetry accurately', () => {
    expect(formatSymmetryBadge(2, 'balanced').tone).toBe('ready');
    expect(formatSymmetryBadge(6, 'skewed').tone).toBe('warn');
    expect(formatSymmetryBadge(11, 'checkHardware').tone).toBe('error');
  });

  it('distinguishes matched, mismatched, and offline bidirectional link states', () => {
    expect(resolveBidirectionalState({ reachable: true, hmacVerified: true, raceMatchState: 'matched' }).label).toBe('Bidirectional Link OK');
    expect(resolveBidirectionalState({ reachable: true, hmacVerified: true, raceMatchState: 'mismatch' }).tone).toBe('warn');
    expect(resolveBidirectionalState({ reachable: false, hmacVerified: false, raceMatchState: 'unbound' }).tone).toBe('error');
  });

  it('computes aggregate pending and mirror health across multiple races', () => {
    const out = summarizeRaceBackups([
      { raceId: 'cebu-21k', pendingCount: 0, deliveredCount: 1482, deadLetterCount: 0, archivedRawCount: 14920, backupCopiesCount: 3, backupTargetCount: 3 },
      { raceId: 'cebu-10k', pendingCount: 14, deliveredCount: 890, deadLetterCount: 1, archivedRawCount: 9110, backupCopiesCount: 2, backupTargetCount: 3 },
    ]);
    expect(out.totalPending).toBe(14);
    expect(out.degradedMirrorRaces).toBe(1);
  });
});
```

- [ ] **Step 2: Run Vitest to confirm failure**

Run: `npm --prefix rust-timing-console/ui test`
Expected: FAIL.

- [ ] **Step 3: Implement `viewModels.ts`, `AlignmentTab.tsx`, `ConnectionStatusTab.tsx`, `RaceBackupsTab.tsx`, `EasySetupTab.tsx`, and wire into `App.tsx`**

Ensure zero dead controls, accessible keyboard navigation (`F1-F5` tabs), crisp light/dark contrast, zero em dashes, and clear branded confirmation modals for destructive/mode-changing operations.

- [ ] **Step 4: Run Vitest, TypeScript lint, and Vite production build**

Run: `npm --prefix rust-timing-console/ui test && npm --prefix rust-timing-console/ui run lint && npm --prefix rust-timing-console/ui run build`
Expected: PASS (exit code 0).

- [ ] **Step 5: Commit**

```bash
git add rust-timing-console/ui/
git commit -m "feat(rust-console): implement 1-Chip Alignment, Connection Status, Race Backups, and Easy Setup tabs"
```

---

### Task 11: Full Verification Gate (Rust Release Build, Live `server.ts` Handshake Test, Playwright Visual Audit & Zero-Touch Check)

**Files:**
- Create: `rust-timing-console/ui/tests/console-ui.spec.ts`
- Create: `rust-timing-console/README.md` (concise build, run, DLL placement, and verification instructions)

**Interfaces:**
- Consumes: All Rust modules (Tasks 1-8) and isolated UI (Tasks 9-10).
- Produces: Verified Windows binary (`cargo build --release`), verified Playwright desktop screenshots in Light & Dark modes across all 5 tabs inspected via `read_file`, zero console/overflow errors, and verified clean `git status` outside `rust-timing-console/` and `docs/superpowers/`.

- [ ] **Step 1: Write Playwright visual & click-through delivery test (`rust-timing-console/ui/tests/console-ui.spec.ts`)**

Test all 5 tabs (`Live Timing`, `1-Chip Alignment`, `Connection Status`, `Race Backups & Queues`, `Easy Setup`) at `1440x900` in both **Dark** and **Light** themes using system Chrome (`channel: 'chrome'` fallback on Windows), asserting:
- `document.documentElement.scrollWidth <= window.innerWidth` on every tab
- Zero console errors and zero uncaught page errors
- Real click-through state transitions (switching tabs, toggling Light/Dark theme, locking a test chip, opening race backup actions, running Easy Setup step checks)
- Capturing evidence screenshots to `C:\Users\patri\.gemini\antigravity\brain\79219ca7-877f-4f2c-a874-c8d4456b7924\scratch\screenshots\` (never polluting workspace root).

- [ ] **Step 2: Run full Rust test suite & release compilation**

Run:
```powershell
cargo test --manifest-path rust-timing-console/src-tauri/Cargo.toml
cargo build --release --manifest-path rust-timing-console/src-tauri/Cargo.toml
```
Expected: Exit code `0`; `rust-timing-console/src-tauri/target/release/racepulse-rust-console.exe` compiled cleanly.

- [ ] **Step 3: Run UI lint, tests, production build, and Playwright visual audit; inspect every screenshot via `read_file`**

Run:
```powershell
npm --prefix rust-timing-console/ui run lint
npm --prefix rust-timing-console/ui test
npm --prefix rust-timing-console/ui run build
```
Run Playwright verification against Vite preview of `rust-timing-console/ui/dist`, then inspect every light & dark screenshot with `read_file` to verify visual clarity, typography, contrast, and alignment.

- [ ] **Step 4: Verify strict zero-touch isolation & existing repo gates**

Run:
```powershell
git status --short
```
Expected: ONLY untracked/added paths under `rust-timing-console/` and `docs/superpowers/`. Zero modified files in `src/`, `server.ts`, `rfid-bridge/`, `rfid-station/`, or root `package.json`. Also verify zero em dashes (`U+2014`) in `rust-timing-console/ui/src/` and `rust-timing-console/src-tauri/src/`.

- [ ] **Step 5: Write `rust-timing-console/README.md` and commit**

```bash
git add rust-timing-console/README.md rust-timing-console/ui/tests/console-ui.spec.ts
git commit -m "test(rust-console): add Playwright UI audit and standalone console README"
```
