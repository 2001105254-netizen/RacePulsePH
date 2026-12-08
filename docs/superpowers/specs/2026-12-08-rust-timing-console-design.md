# RacePulse Rust Timing Console: Architecture & Design Specification

**Date:** 2026-12-08  
**Status:** Ready for User Approval (Builder-Check Completed)  
**Target Directory:** `rust-timing-console/` (100% standalone; zero modifications to existing repo source code)  
**Target Platform:** Windows x86_64 (matching native vendor `rfid.dll` and `rfid_core.dll`)

---

## 1. Intent & Why

RacePulsePH currently splits race-day UHF RFID timing across two separate stacks:
- A `.NET Framework 4.8` WinForms operator app (`rfid-station/`) and C# bridge (`rfid-bridge/`) that wrap `Vup.dll` and package a bundled `node.exe` runtime.
- A React/TypeScript web Timing Console (`src/components/TimingConsole.tsx`) served by `server.ts`.

Operators need a standalone next-generation **Rust Timing Console** built in its own isolated folder (`rust-timing-console/`) that references the existing RacePulse server protocols without touching any existing code. The primary drivers are:
1. **Zero lag under multi-tag mass bursts:** Native Rust ingest decoupled from UI rendering so dense mass starts and pack finishes never freeze the screen or drop reads.
2. **Higher UI readability and visual polish:** Calm, modern, well-organized high-contrast operator interface (light and dark themes) built around RacePulse's brand identity without WinForms visual clutter or alarm fatigue.
3. **Robust 1-RFID-chip alignment and testing:** Purpose-built chute alignment workflow using a single locked test chip with beam-symmetry diagnostics, multipath/plateau warnings, live RSSI/phase traces, stereo audio cueing, and a topology-aware 3-pass walk/jog/body-shielded verification flow.
4. **Easier console setup:** Auto-discovery of VF-787P readers on Ethernet, guided Windows NIC diagnostics, one-click RacePulse server detection, encrypted bridge-key pairing, and one-click station presets.
5. **Bidirectional connection visibility:** Dedicated Connection Status tab showing live link health in both directions (Console -> System and System -> Console, plus Reader <-> Console) paired with a standalone companion browser status view.
6. **Multi-layer per-race backup queues:** Isolated backup storage and exact per-race queue counts (`Pending`, `Delivered`, `Archived`, `Dead-Letter`, `Mirrored`) so multiple races never cross-contaminate and no scan is ever lost.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- Live 100% inside `rust-timing-console/` with its own `Cargo.toml`, `ui/package.json`, and Tauri v2 configuration, referencing existing `server.ts` APIs and `rfid-bridge/vendor/*.dll` without modifying any existing repo file.
- Run purely as a standalone desktop client: eliminate `.NET Framework 4.8`, `Vup.dll`, bundled `node.exe`, and child-process server supervision by calling native 64-bit `rfid.dll` directly via Rust FFI (`libloading`) and connecting to an already-running local or LAN RacePulse server.
- Sustain >= 1,500 raw tag callbacks/s without UI frame drops, queue loss, or unbounded memory growth.
- Own local race selection inside the Rust console (with 1-click **Sync Active Race from System**) so offline recording works immediately into isolated per-race SQLite WAL queues + immutable per-race NDJSON archives + optional secondary/USB mirrors with SHA-256 verification manifests.
- Provide a deterministic simulated VF-787P reader backend so every UI workflow, burst stress test, and 1-chip alignment test can run and pass automated CI tests without physical hardware attached.

### Non-Goals
- Modifying or deleting `src/`, `server.ts`, `rfid-bridge/`, `rfid-station/`, or root `package.json`.
- Spawning or supervising `server.ts` / `node.exe` as a child process (pure standalone client).
- Writing to legacy `%LOCALAPPDATA%\RacePulseRfidBridge\spool\spool.ndjson` (both stations coexist safely without sharing or clobbering mutable spool files).
- Re-running `CrossingWindowAggregator` offline over raw NDJSON archives in v1 (deferred to v2).
- Replacing the cloud/Firebase runner portal, registration flows, payment lists, or full race-ranking spreadsheet management that already live in the web Timing Console.
- Writing, encoding, locking, or killing RFID tags (strict read-only inventory invariant).

### Anti-Goals (Failure Conditions Even If Code Compiles)
- Any UI stutter or frozen feed during a 1,000+ tags/s burst.
- Any test-chip alignment read leaking into a live race's queue, NDJSON archive, or `/api/rfid-events` production endpoint.
- Cross-race queue mixing (for example, switching races in the web browser silently splitting a live recording or flushing Race A's scans while `server.ts` is bound to Race B).
- False-positive mismatch alarms caused by comparing `server.ts`'s global TTL-pruned `localRfidEventsCount` against a single race's delivered count.
- Uncalibrated RF phase data corrupting official finish timestamps.
- Exposing `RACEPULSE_BRIDGE_KEY` in logs, exported diagnostics, UI text, or unauthenticated endpoints.
- Alarm fatigue: flooding the live timing screen with raw dBm/debug chatter when all links are healthy.

---

## 3. Requirements & Non-Functional SLOs

### Functional Flows
1. **Easy Setup Wizard:** Discover VF-787P on LAN (`start_device_scan` + `192.168.0.128:1969` probe), check host Ethernet adapter for `192.168.0.x`, auto-detect running local/LAN RacePulse server (`/api/health`), save DPAPI-encrypted bridge key + test HMAC handshake, and select a station preset (`2-Port Finish Line`, `4-Port Mass Start + Mat`, `8-Port Full Finish Chute`, or `Custom`) with configurable per-antenna zone roles and TX powers.
2. **Local Race Selector & Ownership (Decided by User):**
   - Operators select an existing local race or create a new local `race_id` + label directly inside the Rust console header/selector, enabling immediate offline-first recording before `server.ts` is even online.
   - When `server.ts` is reachable and reports a bound race via `/api/bridge/race-summary`, a 1-click **Sync Active Race from System** button creates/selects that `race_id` in the Rust console.
   - Switching races in the web browser NEVER silently switches the Rust console's active recording `race_id`. Instead, if `console.activeRaceId != server.bridgeRaceId`, delivery pauses cleanly for the mismatched race with a clear actionable banner (`System bound to <other_race>; local scans remain safely queued for <active_race>`).
3. **Bidirectional Connection Status Tab (Strict Zero-Touch Decided by User):**
   - **Reader <-> Console:** TCP link state, firmware version, reader temperature (C), detected antenna count, TX powers (dBm), raw read rate (`tags/s`), watchdog heartbeat age.
   - **Console -> System (Outbound):** HTTP reachability (`/api/health`), HMAC auth verification (`/api/bridge/race-summary`), RTT latency (last / p95 ms), configured server URL, outbound batch queue depth for the active race.
   - **System -> Console (Confirmed Receipt & Hub State, `[Our Call]`):** Because untouched `server.ts` only reports global TTL-pruned `localRfidEventsCount` on `/api/bridge/race-summary`, confirmation uses three honest, zero-false-alarm signals:
     1. Exact echoed `lastAckedEventId`, `lastAckedServerSeq`, and `lastAckedAt` parsed directly from each `POST /api/rfid-events/batch` HTTP 2xx response.
     2. Server-reported `bridgeRaceId`, `raceName`, `activeCheckpoint`, and `bridgeConfigured` from `GET /api/bridge/race-summary` (explicitly matching or flagging mismatch against `console.activeRaceId`).
     3. Server Hub Totals (`localRfidEventsCount`, `localChipReadsCount`) labeled clearly as hub-wide totals (never falsely equality-checked against one race's count), plus live subscriber count on the embedded companion status stream (`127.0.0.1:4787/api/status/stream`).
   - **Standalone Companion Status Page (`http://127.0.0.1:4787/status`):** Served by the Rust console's embedded `axum` server so operators can pin a live **System <-> Console** browser tab directly alongside the existing RacePulse Timing Page with zero modifications to existing code.
4. **1-RFID-Chip Alignment Studio:** Lock onto one test chip (2-second strongest-RSSI capture or manual hex entry), render a topology-aware interactive top-down chute map matching the active preset's `antenna_roles`, live RSSI & raw RF phase/channel waveforms, **Beam Symmetry Meter** (Left/Right dB delta and Pre/Post timing balance where applicable), plateau/multi-peak warnings, low-latency stereo audio cueing (`cpal`) with per-antenna Solo/Mute, and an adaptive **3-Pass Verification Checklist** (Walk, Jog, Body-Shielded) producing a concrete `PASS` or `ADJUST` verdict.
5. **Live Timing Workspace:** Calm high-readability operations screen with active local Race selector, Mode switcher (`Standby` / `Test` / `Live`), compact chute zone pulse strip, low-latency crossing feed (latest 200 crossings via bounded ring buffer), active race queue counters, and one-click **Clear Dedupe (Pre-Gun)** action.
6. **Per-Race Backups & Queues Workspace:** Table of all recorded races, each showing independent counts (`Pending`, `Delivered`, `Archived`, `Dead-Letter`, `Mirrored`), backup layer health badges (Primary WAL, Raw NDJSON Archive, Secondary/USB Mirror), secondary mirror folder/USB picker, and per-race actions: **Flush Pending** (when `server.ts` is bound to that race), **Idempotent Resync Window** (original `bridge_event_id`), **Export Window / Full Race NDJSON** (for RacePulse's *Recover Spooled Scans* modal), **Backup Snapshot Now**, and **Verify SHA-256 Checksums**.

### Non-Functional SLOs
| Metric | Target | Enforcement Mechanism |
| :--- | :--- | :--- |
| Reader callback hot path | `< 2 us` p99, zero heap allocs/disk I/O | Lock-free bounded `crossbeam_channel::try_send` (capacity 65,536) |
| UI frame responsiveness | `>= 60 fps` (`<= 16.7 ms` frame budget) under 1,500 raw reads/s | Rust aggregates & pushes coalesced UI snapshots at 20-30 Hz via `tauri::ipc::Channel` |
| Local durability (RPO) | `<= 50 ms` on process crash / power cut | Per-race SQLite WAL (`PRAGMA synchronous=NORMAL`), 40 ms / 100-event batch transactions + append-only NDJSON flush |
| Offline continuity | `100%` capture during LAN/Wi-Fi/server outage | Bounded local SQLite WAL (tested up to 250,000 events/race) + auto-resume delivery when server reconnects & matches race |
| Timestamp precision | Sub-millisecond monotonic ordering | Windows `QueryPerformanceCounter` anchored to `GetSystemTimePreciseAsFileTime`, stored as integer ticks/ms (zero float timestamps) |
| Clock drift detection | Warn operator if wall clock jumps `> 250 ms` | Monotonic vs wall-clock drift check every 10 s |

---

## 4. Load Estimation Math (3,000-Runner Race, 4-8 Antennas)

1. **Average RPS (4-hour race = 14,400 s):**
   - `3,000 runners x 2 checkpoints x ~15 raw RF sightings/crossing = 90,000 raw sightings`
   - `90,000 / 14,400 s = 6.25 raw callbacks/s` (~`0.42` resolved crossings/s average).
2. **Peak RPS (Mass gun start or dense finish surge):**
   - `50-100 runners in zone simultaneously x 10-15 reads/s per tag = 500-1,500 raw tag callbacks/s` on the native `rfid.dll` callback thread.
   - 300 ms sliding crossing window condenses raw hits into **`30-80` resolved crossings/s** (`peak write RPS` to SQLite WAL = ~`2-5` batched transactions/s).
   - Batched HTTP delivery (up to 500 events/req, matching `server.ts` `/api/rfid-events/batch`) = **`1-5` HTTP requests/s peak**.
3. **Storage Growth (Per Race Across 3 Backup Layers):**
   - Raw archive: `100,000 raw samples x ~220 B = ~22 MB` (NDJSON).
   - Per-race SQLite WAL (`crossings` + indexes): `10,000 crossings x ~350 B x 2.5x index factor = ~8.8 MB`.
   - Secondary/USB mirror (online SQLite backup + NDJSON copy + SHA-256 manifest): `~31 MB`.
   - Total per 3,000-runner race: **`~62-85 MB`** (~`4.2 GB/year` at 50 races/year). Single local SSD handles decades of events effortlessly.
4. **Network Bandwidth (LAN / Loopback):**
   - Live sync peak: `80 crossings/s x ~420 B JSON = ~33.6 KB/s (~0.27 Mbps)`.
   - 1-chip alignment test stream: `40 Hz x ~220 B JSON = ~8.8 KB/s (~0.07 Mbps)`.
   - Companion status SSE stream: `2 Hz x ~1.2 KB JSON = ~2.4 KB/s (~0.02 Mbps)`.
   - **Conclusion:** Neither network nor disk I/O is saturated; the dominant risk is main-thread UI blocking and synchronous disk writes under 1,500 callbacks/s bursts, which a multi-threaded Rust pipeline eliminates structurally.

---

## 5. Architecture Approaches Considered & Selected

| Approach | Summary | Trade-offs | Verdict |
| :--- | :--- | :--- | :--- |
| **1. Tauri v2 + Native Rust Core (Selected)** | Rust owns all hardware FFI, lock-free burst ingestion, crossing physics, per-race SQLite WAL + backups, audio, and Axum status API; streams coalesced snapshots over `tauri::ipc::Channel` to an isolated React/Tailwind v4 UI rendered in OS WebView2. | Uses built-in Windows WebView2 (~60-120 MB window RAM); delivers superior typography, OKLCH theming, responsive SVG chute maps, and compact NSIS packaging with zero `node.exe` or `.NET 4.8`. | **Selected** |
| **2. Pure Rust `egui` / `eframe`** | Single ~12 MB GPU-rendered binary using immediate-mode widgets and `egui_plot`. | Lowest RAM (~30 MB) and fast raw plots, but visual hierarchy, dense tables, and typography polish take far more custom code and read as an engineering utility rather than a clean RacePulse app. | Rejected |
| **3. Pure Rust `Slint`** | Native declarative `.slint` UI compiled into Rust binary. | Clean native vector UI, but GPLv3 / commercial-attribution desktop licensing adds friction and charting/table ecosystems are thinner than Web/Canvas or `egui_plot`. | Rejected |

### Summary of Decisions & Engineering Calls
- **User Decisions:**
  1. **Approach 1 (Tauri v2 + Rust Core)** selected.
  2. **Console-Owned Active Race + 1-Click Sync from System:** Operators select/create the local race in Rust for immediate offline capture without browser switches splitting a live race.
  3. **Pure Standalone Client:** Zero Node supervision or bundled `node.exe`; connects to an already-running local or LAN RacePulse server.
  4. **Strict Zero-Touch Existing Code:** 100% of files inside `rust-timing-console/`, with bidirectional status in the Rust Connection Status tab + companion browser page (`http://127.0.0.1:4787/status`).
- **Our Engineering Calls (`[Our Call]`, verified during builder check):**
  1. **Conservative Phase Handling (`[Our Call]`):** Keep official crossing timestamps on proven power-weighted RSSI centroid until raw VF-787P `phase` / `freq` units are measured on live hardware; log and visualize raw `phase` / `freq` in Alignment Studio and NDJSON archives, with phase-slope timestamp refinement behind an explicit opt-in calibration flag (`experimental_phase_refinement: false`).
  2. **Preset-Driven `antenna_roles` (`[Our Call]`):** Make antenna-to-zone mapping configurable per preset (matching `docs/mass-start-rfid-playbook.md` for 2-port, 4-port `ANT3/ANT4` mats, and 8-port finish chutes) instead of hardcoding `ANT5-8` as mats.
  3. **Honest Batch-ACK `System -> Console` Verification (`[Our Call]`):** Confirm delivery via echoed `id` + `serverSeq` on `POST /api/rfid-events/batch` responses and bound `bridgeRaceId` on `/api/bridge/race-summary`, labeling global `localRfidEventsCount` accurately as Server Hub Totals to eliminate false mismatch alarms.
  4. **Unambiguous Two-Mode Window Recovery (`[Our Call]`):** Offer **Idempotent Resync Window** (original `bridge_event_id` for clean server recovery) and **Export Window NDJSON** (for Timing Console *Recover Spooled Scans* import after late bib-to-EPC mapping) without silently manufacturing duplicate live IDs.
  5. **Isolated Backup Storage (`[Our Call]`):** Write exclusively to `%LOCALAPPDATA%\RacePulseRustConsole\data\races\<race_id>\` (never mutating legacy `%LOCALAPPDATA%\RacePulseRfidBridge\spool\spool.ndjson`) while supporting Timing-Console-compatible NDJSON export per race.

---

## 6. System Architecture & Module Boundaries

```text
+-------------------------------------------------------------------------+
|                   racepulse-rust-console.exe (Tauri v2)                 |
|                                                                         |
|  [1. Hardware Layer: src-tauri/src/rfid/]                               |
|    - ReaderBackend trait: NativeRfidDll (libloading -> rfid.dll)        |
|      and SimulatedReader (burst + 1-chip chute simulator for tests)     |
|    - Read-only symbol allowlist + compile-time #[repr(C)] offset tests  |
|                               |                                         |
|                               | try_send (<2 us, cap 65,536)            |
|                               v                                         |
|  [2. Ingest & Physics Thread: src-tauri/src/ingest/ & crossing/]        |
|    - Monotonic QPC + precise UTC filetime clock anchor                  |
|    - Dynamic antenna_roles lookup (2-port / 4-port / 8-port / Custom)   |
|    - Mode Router:                                                       |
|        * Standby -> drop raw tags (reader in work_mode = command_mode)  |
|        * Test    -> AlignmentEngine (sandboxed; never touches live DB)  |
|        * Live    -> CrossingWindowAggregator (300ms/600ms, RSSI peak    |
|                     centroid + plateau/multipath diagnostics)           |
|                               |                                         |
|               +---------------+---------------+                         |
|               v                               v                         |
|  [3. Per-Race Backup Store]         [4. Alignment & Stereo Audio]       |
|    src-tauri/src/storage/             src-tauri/src/alignment/ & audio/ |
|    - races/<race_id>/queue.db         - Single-chip EPC lock            |
|      (SQLite WAL, UNIQUE event id)    - Topology-aware beam symmetry    |
|    - races/<race_id>/archive/*.ndjson - Adaptive 3-pass grader          |
|    - Online SQLite Backup + USB       - cpal low-latency stereo cues    |
|      mirror + SHA-256 manifest        - Sandboxed POST /api/rfid-test-  |
|               |                         events (when system linked)     |
|               v                                                         |
|  [5. RacePulse Sync Worker]         [6. Embedded Axum Status Server]    |
|    src-tauri/src/sync/                src-tauri/src/status_api/         |
|    - Single-bound-race guard:         - 127.0.0.1:4787                  |
|      flushes queue matching           - GET /api/status (JSON)          |
|      server_summary.bridgeRaceId      - GET /api/status/stream (SSE)    |
|    - Signed HMAC-SHA256 POST          - GET /status (Companion HTML)    |
|      /api/rfid-events/batch (<=500)                                     |
|    - Records echoed id + serverSeq                                      |
|                               |                                         |
|                               | Coalesced 25 Hz Tauri IPC Channel       |
|                               v                                         |
|  [7. Operator UI: rust-timing-console/ui/ (React + Tailwind v4)]        |
|    - 5 Tabs: Live Timing | 1-Chip Alignment | Connection Status |       |
|              Race Backups & Queues | Easy Setup                         |
+-------------------------------------------------------------------------+
```

---

## 7. Deep Technical Contracts

### 7.1 Native `rfid.dll` FFI Contract (Read-Only Verified)
Runtime-loaded via `libloading` from `vendor/rfid.dll` (searching executable dir first, then `../rfid-bridge/vendor/` during dev, with `rfid_core.dll` co-located).

**Allowed Read-Only Symbols ONLY** (write/lock/kill functions `write6c`, `quick_write_epc`, `lock6c`, `kill6c` MUST NOT be bound):
- `connect_net(ip: *const c_char, port: i32, protocol: i32, handle: *mut i32) -> i32` (`protocol = 0` for TCP)
- `disconnect(handle: i32)`
- `get_ant_count(handle: i32, count: *mut i32) -> i32`
- `get_powers(handle: i32, power_ptr: *mut *mut i32, count: *mut i32) -> i32` (free returned pointer via `c_free`)
- `set_powers(handle: i32, powers: *const i32, count: i32) -> i32` (15-33 dBm validated before call)
- `set_inventory_ants(handle: i32, ants: *const i32, count: i32) -> i32`
- `set_work_mode(handle: i32, mode: i32) -> i32` (`0 = command_mode` for Standby, `1 = auto_mode` for Test/Live)
- `get_reader_temperature(handle: i32, temp: *mut i32) -> i32`
- `get_version(handle: i32, buf: *mut c_char) -> i32`
- `start_listen_auto_read(handle: i32, cb: extern "C" fn(AutoReadOutput)) -> i32`
- `stop_listen_auto_read(handle: i32) -> i32`
- `start_device_scan(cb: extern "C" fn(RfidDevice)) -> i32` / `stop_device_scan() -> i32`
- `c_free(ptr: *mut c_void)`

**Verified `#[repr(C)]` Byte Layouts** (from `Vup.dll` metadata; enforced with `std::mem::offset_of!` unit tests):
- `AutoReadOutput` (1,828 bytes): `ant` (+0), `fin: [i32; 16]` (+4), `fin_count` (+68), `door: [u8; 4]` (+72), `ip: [u8; 16]` (+76), `uid: [u8; 17]` (+92), `epc: [u8; 513]` (+109), `tid: [u8; 513]` (+622), `user: [u8; 513]` (+1135), `id: [u8; 25]` (+1648), `rssi: i32` (+1676), `ts: i32` (+1680), `tag_type: i32` (+1684), `custom1..5: [[u8; 25]; 5]` (+1688), `temperature: f32` (+1816), `phase: i32` (+1820), `freq: i32` (+1824).
- `RfidDevice` (280 bytes): `ip: [u8; 64]` (+0), `port: i32` (+64), `model: [u8; 128]` (+68), `id: [u8; 64]` (+196), `rs485_address` (+260), `rs232_baud` (+264), `rs485_baud` (+268), `ti` (+272), `proto` (+276).

### 7.2 Dynamic Antenna Roles, Crossing Window & 1-Chip Alignment Engine
Grounded in `docs/mass-start-rfid-playbook.md`, `arXiv:2604.14023v1` (beam symmetry + asymmetric edge-peak detection against RSSI plateaus/multi-peaks), `arXiv:2003.05029v1` (trigonometric phase tracking), and `IEEE RFID-TA 2019` (`10.1109/rfid-ta.2019.8892108` sports field timing):

1. **Configurable `antenna_roles` Presets (`[Our Call]`):**
   Each antenna `1..=8` maps to `PreLeft | PreRight | GroundMat | PostLeft | PostRight | Unused`.
   - **2-Port Finish Line (4000 ms dedupe):** `ANT1 = PreLeft`, `ANT2 = PreRight` (side stands at 0 m).
   - **4-Port Mass Start + Mat (750 ms dedupe):** `ANT1 = PreLeft`, `ANT2 = PreRight`, `ANT3 = GroundMat`, `ANT4 = GroundMat` (matches `docs/mass-start-rfid-playbook.md`).
   - **8-Port Full Finish Chute (4000 ms dedupe):** `ANT1 = PreLeft`, `ANT2 = PreRight`, `ANT3 = PostLeft`, `ANT4 = PostRight`, `ANT5..8 = GroundMat`.
   - **Custom:** Operator assigns any port's role + TX power (`15-33 dBm`).
   The Crossing Window Aggregator, Chute Map UI, Stereo Audio Panning (`PreLeft/PostLeft = -0.75`, `GroundMat = 0.0`, `PreRight/PostRight = +0.75`), and 3-Pass Alignment Checklist all derive strictly from the active `antenna_roles` map.

2. **Live Crossing Window (`300 ms` quiet / `600 ms` hard cap, configurable `100-1200 ms`):**
   - Preserves proven zone priority from [CrossingWindowAggregator.cs](file:///c:/Users/patri/Desktop/Holy%20folder/RacePulsePH/RacePulsePH/rfid-bridge/CrossingWindowAggregator.cs): `GroundMat` (`mat-peak`) -> `Pre + Post` (`crossfire-midpoint`) -> `Single-Zone Peak` (`single-zone-peak`), all using power-weighted RSSI centroid (`10^((rssi - peak)/10)`).
   - **Quality Diagnostics:** Detects RSSI saturation plateaus (contiguous samples within 1 dB of peak for > 120 ms) and multipath double peaks (two maxima separated by > 4 dB valley), tagging each crossing as `clean-peak`, `plateau-detected`, or `multipath-split`.
   - **Conservative Phase Recording (`[Our Call]`):** Raw `phase` and `freq` are logged to raw NDJSON and displayed per frequency channel in the Alignment Studio. Official `chosenTicks` timestamps remain strictly RSSI-centroid-based until raw VF-787P phase wrap units are calibrated on live hardware (guarded behind `experimental_phase_refinement: false`).
   - **Pre-Gun Dedupe Flush:** One-click clear of the in-memory duplicate-guard map before firing a wave gun.

3. **1-RFID-Chip Alignment Studio (Completely Sandboxed):**
   - **One-Click Chip Lock:** Operator waves 1 test chip near the chute and clicks **Lock Strongest Chip (2s)** (or pastes hex EPC). Every other chip in the room is ignored.
   - **Topology-Aware Beam Symmetry & Diagnostics:**
     - **Left/Right Balance:** `|peak_rssi(Left) - peak_rssi(Right)|` rated `Balanced (<= 4 dB)`, `Skewed (5-8 dB)`, or `Check Cable/Tilt (> 8 dB)`.
     - **Pre/Post Crossing Symmetry (when Post antennas enabled):** Entry-to-mat vs mat-to-exit skew in ms.
     - **Plateau & Multi-Peak Indicator:** Alerts if metal trusses or wet ground reflections cause double peaks or flat saturation.
     - **Raw Phase/Channel Monitor:** Displays raw `phase` stability grouped by `freq` channel when emitted by the reader (`N/A` if firmware emits 0).
   - **Topology-Adaptive 3-Pass Verification Checklist:**
     - Pass 1 (**Normal Walk**): verifies configured zone sequence (`Pre -> Mat -> Post` on 8-port; `Side Stands + Mat` on 4-port; `Left + Right Side Stands` on 2-port) plus L/R balance `<= 4 dB`.
     - Pass 2 (**Jog / Sprint**): verifies `>= 3` hits inside the crossing window at faster speed.
     - Pass 3 (**Body-Shielded Pass**): chip held against torso/water bottle, verifying detection across active antennas with zero blackout.
   - **Stereo Audio Engine (`cpal`):** Lock-free synth thread with Geiger cadence proportional to RSSI, stereo panning from `antenna_roles`, per-antenna Solo/Mute, and master volume/mute.

### 7.3 Per-Race Isolated Multi-Backup Storage Engine (`rusqlite` WAL)
Directory layout under `%LOCALAPPDATA%\RacePulseRustConsole\data\` (completely separate from legacy `%LOCALAPPDATA%\RacePulseRfidBridge\`):
```text
data/
  index.db                          # Local race registry, active race_id, presets, mirror path
  races/
    <race_id>/
      queue.db                      # Per-race SQLite WAL (crossings + sync cursor)
      archive/
        raw-YYYYMMDD.ndjson         # Append-only immutable raw sightings (includes raw phase/freq)
        crossings-YYYYMMDD.ndjson   # Append-only immutable resolved crossings
      backups/
        snapshot-YYYYMMDD-HHMMSS.db # Online SQLite Backup API point-in-time snapshot
        manifest.sha256.json        # SHA-256 checksums for every backup artifact
```

**Core SQLite Schema per Race (`queue.db`, `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;`):**
```sql
CREATE TABLE IF NOT EXISTS crossings (
  seq                 INTEGER PRIMARY KEY AUTOINCREMENT,
  bridge_event_id     TEXT    NOT NULL UNIQUE,
  race_id             TEXT    NOT NULL,
  epc                 TEXT    NOT NULL,
  antenna             INTEGER NOT NULL CHECK (antenna BETWEEN 1 AND 8),
  timestamp_iso       TEXT    NOT NULL,
  monotonic_ticks     INTEGER NOT NULL,
  monotonic_freq      INTEGER NOT NULL,
  clock_source        TEXT    NOT NULL,
  peak_rssi           INTEGER NOT NULL,
  hit_count           INTEGER NOT NULL,
  entry_antenna       INTEGER NOT NULL,
  peak_antenna        INTEGER NOT NULL,
  exit_antenna        INTEGER NOT NULL,
  crossing_method     TEXT    NOT NULL,
  first_seen_delta_ms INTEGER NOT NULL,
  quality_flag        TEXT    NOT NULL DEFAULT 'clean-peak',
  delivery_state      TEXT    NOT NULL DEFAULT 'pending'
                      CHECK (delivery_state IN ('pending','delivered','dead_letter')),
  attempt_count       INTEGER NOT NULL DEFAULT 0,
  last_http_status    INTEGER,
  server_seq          INTEGER,
  last_error          TEXT,
  acked_at_ms         INTEGER,
  created_at_ms       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_crossings_state_seq
  ON crossings (delivery_state, seq);

CREATE INDEX IF NOT EXISTS idx_crossings_created_at
  ON crossings (created_at_ms);
```

**Three-Layer Per-Race Backup Strategy & Exact Queue Counts:**
1. **Layer 1 (Primary WAL Queue):** Every resolved crossing is inserted in 40 ms / 100-event SQLite transactions with `INSERT OR IGNORE` on `UNIQUE(bridge_event_id)`.
2. **Layer 2 (Immutable Raw + Crossing NDJSON Archive):** Simultaneously appended to `races/<race_id>/archive/` and never deleted or compacted by delivery acks.
3. **Layer 3 (Multi-Copy Backup Mirror):** Periodic (default every 60 s when dirty, plus on-demand button) non-blocking online backup via `rusqlite::backup::Backup` into `races/<race_id>/backups/` AND an optional user-selected secondary path (external USB flash drive or second partition) with updated `manifest.sha256.json`.
4. **Per-Race Queue Counts & Recovery Actions:**
   - Every race independently reports `pendingCount`, `deliveredCount`, `deadLetterCount`, `archivedRawCount`, `backupCopiesCount` (with last snapshot timestamp & SHA-256 verification status).
   - **Idempotent Resync Window (`[Our Call]`):** Re-marks crossings in `[start_ms, end_ms]` as `pending` keeping original `bridge_event_id` for zero-duplicate server disaster recovery.
   - **Export Window / Full Race NDJSON (`[Our Call]`):** Writes a RacePulse Timing Console-compatible NDJSON file (`Recover Spooled Scans` format) for operator import after late bib-to-EPC mapping without fabricating duplicate live IDs.

### 7.4 Existing RacePulse System Sync & Bidirectional Status Protocol
**Console -> RacePulse `server.ts` (100% compatible with existing untouched endpoints):**
- Signing: `HMAC-SHA256(key = RACEPULSE_BRIDGE_KEY, msg = "{unix_seconds}.{uuid_v4_hex}.{raw_json_body}")` sent in headers:
  - `X-RacePulse-Bridge-Timestamp`
  - `X-RacePulse-Bridge-Nonce`
  - `X-RacePulse-Bridge-Signature`
- Endpoints consumed:
  - `GET /api/health` (liveness + RTT + `bridgeKeyLoaded` + `bridgeConfigured` + `bridgeRaceId`)
  - `GET /api/bridge/race-summary` (authenticated; retrieves `raceId`, `raceName`, `status`, `activeCheckpoint`, `waveClocks`, `counts`, hub-wide `localRfidEventsCount`, `localChipReadsCount`)
  - `POST /api/rfid-events/batch` (1-500 resolved crossings per batch; parses echoed `id` + `serverSeq` from response to confirm `System -> Console` receipt; honors `429 Retry-After`; retries `5xx`/timeouts with exponential backoff + jitter; quarantines non-retryable `400/409` validation errors to `dead_letter`)
  - `POST /api/rfid-test-events` (sandboxed alignment events only when in `Test` mode)

**Single-Bound-Race Sync Scheduler:**
- Because untouched `server.ts` binds one active `bridgeRaceId` at a time (`getEffectiveBridgeRaceId()`), the Rust sync worker checks `server_summary.bridgeRaceId` before every batch flush.
- Any local race whose `race_id == server_summary.bridgeRaceId` flushes automatically; all other local races with pending scans remain safely queued (`Paused: bind RacePulse to <race_id> to flush`) and resume immediately once the organizer opens that race in the web Timing Console.

**System <-> Console Embedded Status Server (`axum`, default `127.0.0.1:4787`):**
- `GET /api/status` — JSON snapshot of bidirectional link state (`consoleToSystem`, `systemToConsole`, `readerToConsole`, `activeLocalRace`, `serverBoundRace`, `raceMatchState`, `perRaceQueues`, `clockDriftMs`). Zero secrets.
- `GET /api/status/stream` — `text/event-stream` (`axum::response::Sse` with 15 s `KeepAlive`) pushing live connection transitions at 2 Hz.
- `GET /status` — Self-contained high-contrast HTML companion status page (light/dark aware) for opening right beside the existing RacePulse web Timing Page.

### 7.5 Security & Secret Hygiene Boundaries
- **Secret Storage:** `RACEPULSE_BRIDGE_KEY` stored via Windows DPAPI (`CryptProtectData` scoped to current Windows user) inside `%LOCALAPPDATA%\RacePulseRustConsole\secret.dpapi`, never in plain-text config JSON, never printed to logs, never sent back to the WebView frontend after save (frontend only sees `bridgeKeyConfigured: true` + last-4 fingerprint).
- **Input Validation:** Strict hex EPC validation (`/^[0-9A-F]{8,128}$/`), race ID validation (`/^[a-zA-Z0-9_-]{1,128}$/` rejecting path traversal `..` and reserved names), antenna bounds (`1..=8`), TX power bounds (`15..=33 dBm`), and URL scheme validation (`http://` on loopback/RFC1918 LAN or `https://` for remote).
- **Embedded HTTP Security:** Binds strictly to `127.0.0.1:4787` by default, strict CORS allowlist (`http://localhost:*`, `http://127.0.0.1:*`), read-only status routes only (zero mutating routes over HTTP).

---

## 8. Operator UI Design & Layout Architecture

Grounded in `.impeccable.md`, `AGENTS.md`, and anti-alarm-fatigue HMI design (`OpenAlex W2955784706`):
- **Color System (OKLCH, 60/30/10 split, Light + Dark modes):**
  - Dark default (race-day canopy/glare tested) + high-contrast Daylight Light mode toggle for direct outdoor sunlight.
  - Charcoal brand header, neutral slate canvas/cards, RacePulse red strictly reserved for brand mark, primary destructive/arm actions, and active `LIVE` state; semantic emerald/amber/crimson pills for connection and queue health.
- **Typography & Spacing:** 4 sizes (`H1 24px`, `H2 16px`, `Body 14px`, `Caption 12px`), 2 weights (`600 semibold`, `400 regular`), `tabular-nums` monospace for clocks, RSSI dBm, RTT ms, and queue counts; strict 4px/8px grid.
- **Calm-by-Default Hierarchy:** When Reader, System, and Backups are healthy, status indicators sit quietly in the top bar without flashing alerts. Actionable banners appear only on real faults (disconnected reader, local-vs-server race mismatch, USB mirror missing, clock drift > 250 ms).

### Screen Sketches

```text
+-------------------------------------------------------------------------+
| [RacePulse Mark] RUST TIMING CONSOLE  |  [LIVE] [TEST] [STANDBY]  | Day |
| [Reader: OK 42C] [System: Linked 4ms] [Backups: 3/3 OK]                 |
| Local Race: [ cebu-21k (v) ] [+ New Race] [Sync from System]            |
+---------------+---------------------------------------------------------+
| NAV RAIL      |  TAB 1: LIVE TIMING                                     |
| > Live Timing |  +---------------------------------------------------+  |
|   1-Chip Align|  | Local Race: cebu-21k | System: Bound (Match OK)   |  |
|   Connections |  | Queued: 0 | Delivered: 1,482 | Archived: 14,920   |  |
|   Race Backups|  | [Clear Dedupe (Pre-Gun)]        [Pause Delivery]  |  |
|   Easy Setup  |  +---------------------------------------------------+  |
|               |  [Chute Pulse Strip: adapts to 2 / 4 / 8-port roles]    |
|               |  +---------------------------------------------------+  |
|               |  | Live Crossing Feed (60fps virtualized ring, 200)  |  |
|               |  | 06:42:18.412 | E280..14CB | Mat-2 | -46 dBm | ACK |  |
|               |  | 06:42:18.609 | E280..88A1 | Pre-L | -52 dBm | ACK |  |
|               |  +---------------------------------------------------+  |
+---------------+---------------------------------------------------------+
```

```text
+-------------------------------------------------------------------------+
|  TAB 2: 1-CHIP ALIGNMENT STUDIO (SANDBOXED - NEVER WRITES TO LIVE DB)   |
|  Chip Lock: [ E28011B0A503007BC7F714CB ]  [Lock Strongest 2s] [Unlock]  |
+---------------------------------------+---------------------------------+
| Topology-Aware Chute Map              | Beam Symmetry & Pass Verdict    |
|  PRE-L (ANT1)    MAT (active)  POST-L | L/R Balance: +1.8 dB [BALANCED] |
|  -49 dBm | 14/s  -41 dBm       -50 dBm| Pre/Post Skew: 12 ms [CENTERED] |
|  PRE-R (ANT2)    PEAK          POST-R | Multipath: Clean single peak    |
|  -51 dBm | 13/s                -52 dBm| Raw Phase/Freq: ch 922MHz OK    |
|  [Live RSSI + Phase Sparkline Plot]   | 3-Pass Verification (Adaptive): |
|                                       |  [x] 1. Walk Pass               |
|  Audio: [Vol ===-] [Solo/Mute 1..8]   |  [x] 2. Jog Pass  (>=3 hits)    |
|                                       |  [ ] 3. Body-Shielded Pass      |
+---------------------------------------+---------------------------------+
```

```text
+-------------------------------------------------------------------------+
|  TAB 3: CONNECTION STATUS (BIDIRECTIONAL SYSTEM <-> CONSOLE)            |
|                                                                         |
|  [ VF-787P Reader ] <==== 0.8 ms ====> [ Rust Console ] <==== 3 ms ===> |
|  192.168.0.128:1969                    127.0.0.1:4787   [RacePulse Sys] |
|                                                                         |
|  +---------------------------------+ +--------------------------------+ |
|  | CONSOLE -> SYSTEM (Outbound)    | | SYSTEM -> CONSOLE (Confirmed)  | |
|  | Endpoint: http://127.0.0.1:3000 | | Server Bound Race: cebu-21k    | |
|  | HMAC Auth: Verified             | | Race Match: MATCHED (OK)       | |
|  | RTT: 3 ms (p95: 6 ms)           | | Last ACK: #412 (0.4s ago)      | |
|  | Active Race Pending: 0          | | Hub Totals: 2,372 RFID events  | |
|  |                                 | | Companion Status Tabs: 1 open  | |
|  +---------------------------------+ +--------------------------------+ |
|  [Test Full Round-Trip Ping]   [Open Companion Status in Browser :4787] |
+-------------------------------------------------------------------------+
```

```text
+-------------------------------------------------------------------------+
|  TAB 4: RACE BACKUPS & QUEUES (ISOLATED PER RACE)                       |
|  Mirror Folder / USB: [ E:\RacePulseBackups ] [Choose] [Auto: 60s ON]   |
|  +-------------------------------------------------------------------+  |
|  | Race ID      | Pending | Delivered | Archived | Dead | Copies     |  |
|  | cebu-21k *   |       0 |     1,482 |   14,920 |    0 | 3/3 OK     |  |
|  | cebu-10k     |      14 |       890 |    9,110 |    0 | 3/3 OK     |  |
|  | funrun-5k    |       0 |       412 |    3,840 |    1 | 2/3 No USB |  |
|  +-------------------------------------------------------------------+  |
|  Selected Race Actions: [Flush Pending] [Idempotent Resync Window]      |
|    [Export NDJSON (Timing Console)] [Backup Snapshot] [Verify SHA-256]  |
+-------------------------------------------------------------------------+
```

```text
+-------------------------------------------------------------------------+
|  TAB 5: EASY SETUP WIZARD (PURE STANDALONE CLIENT)                      |
|  Step 1: Reader     [Scan LAN for VF-787P]  IP: 192.168.0.128 : 1969    |
|                     Ethernet NIC Check: [OK - 192.168.0.10 detected]    |
|  Step 2: System     [Auto-Detect Local]     URL: http://127.0.0.1:3000  |
|                     Bridge Key: [••••••••••••8f2a] [Save DPAPI Secret]  |
|                     [Test Bidirectional Handshake]                      |
|  Step 3: Topology   (o) 2-Port Finish Line (4000ms, ANT1-L / ANT2-R)    |
|                     ( ) 4-Port Mass Start + Mat (750ms, ANT1-2 + 3-4 M) |
|                     ( ) 8-Port Full Finish Chute (4000ms, Pre/Mat/Post) |
|                     ( ) Custom Antenna Roles & TX Power (15-33 dBm)     |
+-------------------------------------------------------------------------+
```

---

## 9. Short Architecture Decision Record (ADR)

- **Decision:** Build a standalone **Tauri v2 + Native Rust** desktop timing console in `rust-timing-console/` operating as a pure client (zero Node supervision) that calls `rfid.dll` directly over FFI, owns local per-race selection with 1-click System sync, stores per-race queues in isolated SQLite WAL files with 3-layer backups, syncs to existing untouched `server.ts` via HMAC-SHA256 batches, and serves a bidirectional companion status page over embedded `axum`.
- **Sunk Cost & Coexistence:** The existing `.NET Framework 4.8` station (`rfid-station/`) and C# bridge (`rfid-bridge/`) remain completely untouched as a battle-tested fallback while operators validate and adopt the Rust console in parallel.
- **Rejected Alternatives:** Pure `egui` (lower UI readability/refinement for race-day operators), `Slint` (licensing constraints and smaller ecosystem), spawning `node.exe` inside Rust (unnecessary process-lifecycle coupling), and modifying existing `TimingConsole.tsx` (conflicts with strict zero-touch isolation).
- **Objective Revisit Triggers:**
  1. Once physical VF-787P hardware captures confirm exact `phase` wrap modulus and frequency-channel compensation, enable `experimental_phase_refinement` after benchmark validation.
  2. If a future timing laptop lacks WebView2 or RAM drops below 4 GB, swap only the frontend crate to `egui` while keeping 100% of the Rust core engine unchanged.
  3. If the user later requests an embedded `Console Link` tab directly inside the existing web Timing Console, wire one read-only React panel to `http://127.0.0.1:4787/api/status/stream`.
  4. If a non-VANCH reader (e.g., Impinj LLRP over TCP) is added, implement the existing `ReaderBackend` trait without altering ingest, crossing physics, storage, or UI.

---

## 10. Verification & Testing Strategy (Left to Builder Plan)

All production modules follow strict Red-Green-Refactor TDD:
1. **Rust Unit & ABI Tests (`cargo test`):**
   - Compile-time / test-time `offset_of!` layout verification for `AutoReadOutput` and `RfidDevice`, plus static assertion that no RFID tag-write symbols are bound.
   - Crossing window unit tests across all 3 topologies (2-port, 4-port `ANT3/ANT4` mats, 8-port full chute), plateau/multipath quality flags, and pre-gun dedupe clear.
   - 1-chip alignment tests (strongest-chip lock, stray-EPC rejection, L/R beam symmetry grading, topology-adaptive 3-pass checklist, strict zero-write proof to live `queue.db`).
   - Per-race storage & backup tests (isolated race queues, local race creation/switching, `UNIQUE(bridge_event_id)` idempotency, single-bound-race mismatch guard, online `rusqlite::backup::Backup`, SHA-256 manifest verification, NDJSON export format parity).
   - Burst stress test: `SimulatedReader` injecting **2,000 raw tags/s** for 5 seconds, verifying 0 dropped crossings, bounded memory, and sub-millisecond callback latency.
   - HMAC-SHA256 signature parity test and batch-ACK `serverSeq` parser verified against `server.ts`'s exact contract.
   - Embedded `axum` status endpoint + SSE stream integration test.
2. **UI & Delivery Gates (`rust-timing-console/ui`):**
   - `tsc --noEmit`, `vite build`, and headless Playwright verification across Desktop (`1440x900`) in Light & Dark modes across all 5 tabs (`Live Timing`, `1-Chip Alignment`, `Connection Status`, `Race Backups & Queues`, `Easy Setup`) verifying zero console errors, zero horizontal overflow, WCAG AA contrast, and working click-through flows.
   - `git status` verification confirming **zero modifications** to any pre-existing repository source file outside `rust-timing-console/` and `docs/superpowers/`.

---

## 11. Literature & API Verification References

- **Context7 Verified Libraries:** `/tauri-apps/tauri-docs` (`tauri::ipc::Channel`, Windows NSIS bundling), `/rusqlite/rusqlite` (`PRAGMA journal_mode=WAL`, `rusqlite::backup::Backup`), `/tokio-rs/axum` (`axum::response::Sse`, `KeepAlive`, `tower-http` CORS).
- **Scientific Literature (`literature-search-arxiv` & `literature-search-openalex`):**
  - *RFID-based Real-Time Geriatric Gait Speed Monitoring System: Design, Implementation and Clinical Evaluation* (2026) - https://arxiv.org/pdf/2604.14023v1
  - *Phase-based Variant Maximum Likelihood Positioning for Passive UHF-RFID Tags* (2020) - https://arxiv.org/pdf/2003.05029v1
  - *Effectivity of Sports Timing RFID System, Field Study* (IEEE RFID-TA, 2019) - https://doi.org/10.1109/rfid-ta.2019.8892108
  - *A User Requirement-driven Approach Incorporating TRIZ and QFD for Designing a Smart Vessel Alarm System to Reduce Alarm Fatigue* (2019) - https://doi.org/10.1017/s0373463319000547
