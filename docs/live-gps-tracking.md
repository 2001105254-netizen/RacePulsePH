# RacePulsePH offline-first GPS recording, BLE peer mesh relay, and RFID Start/Finish authority

## Timing and tracking authority split

RacePulsePH enforces a strict separation of timing authority across race stations:

| Station / Capability | Authoritative System | Enforced Rules |
| --- | --- | --- |
| **Start Line** | **UHF RFID Scanner only** | GPS geofences never trigger Start; `/runs/checkpoint-pass` rejects Start (`400`); `computeResults` ignores `gps-checkpoint` on Start |
| **Finish Line** | **UHF RFID Scanner only** | GPS geofences never trigger Finish; `/runs/checkpoint-pass` rejects Finish (`400`); `computeResults` ignores `gps-checkpoint` on Finish |
| **Intermediate Course Checkpoints** | **GPS / GPX only** | `TimingConsole` blocks arming UHF RFID scanners on intermediate stations; `computeResults` ignores `rfid-bridge` on intermediate checkpoints and scores GPS/GPX crossings (`gps-checkpoint`) |
| **Live Course Tracking (between Start and Finish)** | **Offline-first GPS + BLE Peer Mesh Relay + On-site LAN Relay + Cloud DTN** | Works offline on smartphone/smartwatch GPS, propagates off-grid coordinates via signed BLE peer-to-peer beacons, relays through passing runners/marshals/LAN Wi-Fi, and backfills Cloud on reconnect |

## How offline live tracking works on smartphones and smartwatches

GNSS satellites (GPS, GLONASS, Galileo, BeiDou) are strictly one-way receive-only broadcasts. To deliver near-live remote visibility without cellular or internet coverage using standard runners' smartphones and Wear OS smartwatches, RacePulsePH implements a four-tier transport stack grounded in peer-reviewed research:

1. **Tier 1: On-device GPS-only recording and Wear OS watch GPS-only mode**:
   - Android Foreground Service (`RunTrackingForegroundService`) + WakeLock + disk-backed NDJSON buffer record 1 Hz GNSS fixes, Kalman smoothing, GPX corridor snapping, off-trail alerts, and intermediate checkpoint crossings with original GNSS timestamps completely offline.
   - Pre-race `offlineRaceContext.ts` caches race checkpoints, wave start times, runner bib registration, private LAN relay URL, and a race-scoped cryptographic `beaconKey`.
   - At no-signal trailheads, runners can tap **Start GPS-only now** and automatically reconcile pre-gun warm-up fixes once official wave start arrives via Firestore or LAN `/api/wave-starts`.
   - Paired Wear OS smartwatches operate in GPS-only mode (avoiding weak-signal 4G LTE battery drain) and forward fixes over Wearable DataLayer (`/racepulse/watch_beacon`) to the runner's phone.
2. **Tier 2: Signed BLE / Wi-Fi Direct Opportunistic Peer Mesh Relay (`MeshRelayPlugin.java` + `opportunisticMeshRelay.ts`)**:
   - Consenting runners (`shareLive: true`) sign compact GPS beacons (`HMAC-SHA256`, 132-bit truncated MAC) using their race-scoped `beaconKey` so carrier phones cannot spoof coordinates.
   - ElastiCast / battery-adaptive cadence broadcasts every **5 s when off-course**, **15 s normally on-course**, and **30 s on low battery (<= 20%) or smartwatch battery-saver mode**.
   - Passing runners, out-and-back leaders, sweepers, and course marshals passively collect peer beacons into a bounded store-carry-and-forward buffer (max 500 beacons, max 6 hops, 24 h TTL, per-runner fairness cap of 24 beacons).
   - As soon as *any* carrier phone hits 4G or aid-station LAN Wi-Fi, it uploads all carried beacons to `/runs/relay-beacons` (Cloud) and/or `/api/live-positions/relay` (LAN). The server re-derives each originating runner's `beaconKey`, verifies the MAC in constant time (`crypto.timingSafeEqual`), and updates `liveRunnerPresence` with `transport: 'peer-mesh-relay'`, `relayHopCount`, and `originSource` (`phone-gps` or `watch-gps`) without regressing newer fixes.
3. **Tier 3: On-site Local Wi-Fi / LAN Relay (`server.ts` `/api/live-positions*`)**:
   - WAL-backed local Express endpoints let venue/aid-station Wi-Fi deliver real-time runner tracking and peer-mesh uploads with zero internet using signed offline LAN leases.
4. **Tier 4: Cloud DTN Backfill (`/runs/checkpoint-pass`)**:
   - Gap-aware Ramer-Douglas-Peucker compaction retains up to 2,000 local samples across multi-hour mountain outages and flushes `backfill: true` bursts on reconnect. Positions older than 30 seconds are strictly labeled **Last known**, never disguised as live.

## Peer-reviewed scientific methodology verification

Verified via the `scientific-literature` plugin (OpenAlex and arXiv):

1. **Smartphone ad-hoc & opportunistic peer mesh**: Lu, Z., Cao, G., & La Porta, T. (2017), *TeamPhone: Networking SmartPhones for Disaster Recovery*, IEEE TMC ([https://doi.org/10.1109/tmc.2017.2695452](https://doi.org/10.1109/tmc.2017.2695452)); Negi, A., Srinivasan, V., & Bachhav, A. S. (2026), *LifeLink: A Bluetooth-Enabled Offline Communication Framework for Disaster Response*, IEEE ECMI ([https://doi.org/10.1109/ecmi68341.2026.11602838](https://doi.org/10.1109/ecmi68341.2026.11602838)); Salamanca, M. P., Cables, E., & Ramírez, J. C. (2025), *Conecta2: An Android App for Communication between Disaster Survivors through an ad hoc Network* ([https://doi.org/10.15446/ing.investig.110710](https://doi.org/10.15446/ing.investig.110710)); Furutani, T., Kawamoto, Y., & Nishiyama, H. (2019), *Virtual-Cell-Based Wi-Fi Direct*, IEEE TETC ([https://doi.org/10.1109/tetc.2019.2891713](https://doi.org/10.1109/tetc.2019.2891713)).
2. **BLE Offline Finding Networks & Adaptive Duty Cycling**: Li, T., Liang, J., & Ding, Y. (2023), *On Design and Performance of Offline Finding Network (ElastiCast)*, IEEE INFOCOM ([https://doi.org/10.1109/infocom53939.2023.10228880](https://doi.org/10.1109/infocom53939.2023.10228880)); Yu, T., Henderson, J., & Tiu, A. F. (2022/2024), *Security and Privacy Analysis of Samsung's Crowd-Sourced Bluetooth Location Tracking System* ([https://arxiv.org/pdf/2210.14702v2](https://arxiv.org/pdf/2210.14702v2), [https://openalex.org/W7135335220](https://openalex.org/W7135335220)); Sun, C.-I., Huang, J.-T., & Weng, S.-C. (2019), *City Marathon Active Timing System Using Bluetooth Low Energy Technology*, Electronics ([https://doi.org/10.3390/electronics8020252](https://doi.org/10.3390/electronics8020252)).
3. **Smartwatch marathon live tracking & battery constraints**: Hochreiter, D. (2025), *An Explorative Evaluation of Using Smartwatches to Track Athletes in Marathon Events*, MDPI ECSA-12 ([https://doi.org/10.3390/ecsa-12-26553](https://doi.org/10.3390/ecsa-12-26553)).
4. **Mountain DTN, tropical forest GNSS accuracy & wilderness safety**: Huang, Y.-T., Chen, Y.-C., & Huang, J.-H. (2009), *YushanNet*, IEEE MDM ([https://doi.org/10.1109/mdm.2009.61](https://doi.org/10.1109/mdm.2009.61)); Keefe, R. F., Wempe, A. M., & Becker, R. M. (2019), *Positioning Methods and the Use of Location and Activity Data in Forests*, Forests ([https://doi.org/10.3390/f10050458](https://doi.org/10.3390/f10050458)); Fauzi, M. F., Idris, N. H., & Yahya, M. H. (2016), *Tropical forest tree positioning accuracy* ([https://openalex.org/W2620907375](https://openalex.org/W2620907375)); Hoffman, M. D., Longobardi, C., & Burt, C. (2018), *GPS Tracker-Enabled Rescue of a Lost Runner During a Wilderness Ultramarathon* ([https://doi.org/10.1249/jsr.0000000000000523](https://doi.org/10.1249/jsr.0000000000000523)); *Localization with Noisy Android Raw GNSS Measurements* ([https://arxiv.org/pdf/2309.08936v2](https://arxiv.org/pdf/2309.08936v2)); *Route-Constrained Robust Fusion Estimation* ([https://arxiv.org/pdf/2606.19687v1](https://arxiv.org/pdf/2606.19687v1)).
5. **Hardware-backed off-grid alternatives (future optional tiers)**: Sciullo, L., Trotta, A., & Di Felice, M. (2019), *LOCATE LoRa Emergency System* ([https://doi.org/10.1016/j.adhoc.2019.101993](https://doi.org/10.1016/j.adhoc.2019.101993)); Muladi et al. (2024), *LoRa Mesh Mountain Climber Tracking* ([https://doi.org/10.18280/ijsse.140610](https://doi.org/10.18280/ijsse.140610)); Hochreiter, D. (2024), *Marathon LoRa Mobile Gateways* ([https://doi.org/10.3390/ecsa-11-20523](https://doi.org/10.3390/ecsa-11-20523)); *Direct-to-Cell Satellite RAN* ([https://arxiv.org/pdf/2506.00283v8](https://arxiv.org/pdf/2506.00283v8), [https://arxiv.org/pdf/2612.00709v1](https://arxiv.org/pdf/2612.00709v1), [https://doi.org/10.33012/2025.20462](https://doi.org/10.33012/2025.20462)).

Location sharing and peer mesh relay are not an emergency rescue guarantee. Retain staffed checkpoints, sweepers, and an independent emergency communication plan.
