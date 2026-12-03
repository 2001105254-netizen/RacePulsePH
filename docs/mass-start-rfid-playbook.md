# Mass-Start Anti-Miss RFID Playbook

When runners pack shoulder-to-shoulder at the starting line and cross together at the horn, missed start scans come from four compounding layers: crowd density, UHF radio-frequency attenuation/collisions, hardware bridge spool latency, and pre-gun software lockouts. This playbook combines peer-reviewed sports-timing and crowd-flow research with RacePulsePH's upgraded **Mass Start + Mat** pipeline so start-line misses drop as close to zero as physics allows, and any remaining occlusion is caught and reconciled safely.

---

## 1. Physical Crowd Geometry & Corral Flow

1. **Staggered Wave Starts & Pace Corrals**:
   - Release distance waves separately (`21K`, `10K`, `5K`, etc.) and seed fast/front-pack runners ahead of casual walkers inside large waves.
   - Peer-reviewed marathon measurements (*Peckover, Raineri & Scanlan, 2022*) found that adding corral geometry and wave starts reduced start density from `1.48-3.01` down to `0.52-1.20 runners/m^2` and peak flow from `102-152` down to `36-59 runners/min/m`.
2. **3-5 m Clean RF Holding Buffer Behind the Start Line**:
   - Hold runners behind physical tape **3-5 meters upstream** of the RFID antennas and ground mat until the horn sounds.
   - **Why**: Static front-row tags parked inside the antenna beam before the gun saturate the reader's time slots and can trigger duplicate-suppression windows right before movement begins. Holding runners 3-5 m back ensures they enter the RF zone already moving and stretching apart longitudinally (*Bain & Bartolo, 2019*; *Jena & Mishra, 2023*).
3. **3-4 m Controlled Start Chute Width**:
   - Narrow the funnel to **3-4 meters** across the mat/stands so all bibs pass within the main antenna lobes and lateral torso shielding stays bounded to 3-4 runners abreast.

---

## 2. 4-Antenna Array: Side Stands + Ground RFID Scanner Mat (`ANT1-ANT4`)

Human tissue and sweat strongly absorb and detune 860-960 MHz UHF signals (*Švanda & Polívka, 2007*; *Hasani et al., 2014*; *Tajin et al., 2021*). Relying on two side stands alone leaves a shadowing blind spot in the middle of a 4-runner row (*Immerzeel, 2012*; *Muehlmann et al., 2009*).

```text
  [ Holding Tape: 3-5 m upstream ]
        |   runners wait here pre-gun (outside RF cone)
        v
  === Chute Width: 3-4 m =====================================
  [ANT1 Side Stand (LHCP/CP)]     [ANT2 Side Stand (RHCP/CP)]
       \--->   [ ANT3 Ground RFID Scanner Mat ]   <---/
  ============================================================
        |   5-15 m velocity dispersion opens torso gaps
        v
  === Optional Breakout Zone (same Start or Backup Mat) ======
               [ ANT4 Ground Mat / Overhead Truss ]
  ============================================================
```

- **`ANT1` + `ANT2` (Side Stands at 0 m)**: Mount at chest height (~1.1-1.3 m), angled slightly forward (15-20 deg downstream) rather than pointing backward into the waiting corral. Circularly polarized antennas reduce orientation sensitivity when arms swing across bibs.
- **`ANT3` (Ground RFID Scanner Mat at 0 m)**: Radiates upward from underneath runners' legs/torsos, bypassing horizontal chest-to-chest occlusion across the middle of the pack.
- **`ANT4` (Secondary Breakout Mat or Overhead Truss)**:
  - **Best for mass starts**: Place `ANT4` **10-15 m past the primary Start line** (or configure a second checkpoint with `type: 'start'` in **Race Setup**, e.g. `Start Breakout Mat`). As *Immerzeel (2012)* notes, pack dispersion over the first 10 m opens clean air gaps around runners who were shadowed at 0 m.
  - **Alternative**: Mount `ANT4` on an overhead gantry truss tilted 45 deg downward over the center lane.
- **Bib Tag Decoupling**: Attach passive UHF inlays on **3-5 mm closed-cell foam spacers** behind the chest bib (*Ziai & Batchelor, 2010*; *Paramasivam et al., 2024*), worn flat on the front torso (never folded, never pinned through the antenna trace, and kept clear of foil gel packs or chest hydration flasks).

---

## 3. VF-787P Reader Utility Tuning (Before Starting the Bridge)

Because `RacePulseTimingStation.exe` and `RacePulseRfidBridge` are intentionally **read-only** (they never alter reader RF registers), configure the VF-787P once in the vendor **RFID Reader Management System** before closing it and launching Timing Station:

| Setting | Recommended Value for Mass Start | Engineering Reason |
| :--- | :--- | :--- |
| **Anti-Collision Mode** | EPC Gen2 **Dynamic Q** (initial `Q = 5` or `6`, range `Q = 2..8`) | 32-64 ALOHA time slots match dense start clusters without stalling (*Lee et al., 2005*; *Eom & Lee, 2010*; *Su et al., 2017*). |
| **Gen2 Session** | **Session `S2` or `S3`**, Target **`A -> B`** (single-target) | Silences each inventoried tag for >= 2 s so strong front-row tags cannot starve weaker mid-pack tags via the capture effect (*Salah et al., 2015*; *Wang et al., 2018*). |
| **RF Output Power** | Calibrated to cover the 3-4 m chute without reading the 3-5 m holding buffer | Prevents pre-gun bleed while maintaining full read margin across center lanes. |
| **Active Ports** | Enable `ANT1`, `ANT2`, `ANT3`, `ANT4` | Matches the **Mass Start + Mat** preset in Timing Station. |

---

## 4. RacePulsePH Software Pipeline & Operator Sequence

RacePulsePH implements five dedicated safeguards across the Windows bridge, local Express hub, and Timing Console:

1. **Non-Blocking Batched Bridge Spool (`rfid-bridge`)**: `RfidBridgeService` decouples `ListenAutoOutput` tag callbacks from disk `Flush(true)` using a lock-free `ConcurrentQueue` drained in 40 ms / 100-event batches, delivers up to 100 reads per signed batch POST, and exposes `ResetDedupeCache()`.
2. **Pre-Gun Dedupe & Lockout Immunity (`timing.ts`, `TimingConsole.tsx`)**:
   - `Mass Start + Mat` preset lowers bridge duplicate guard from `4000 ms` to `750 ms` across `ANT1-ANT4`.
   - When a wave gun fires in **Start Roll Call**, `TimingConsole` automatically anchors replay to `gunStartTime - 5000 ms` via `GET /api/rfid-events?afterTimestamp=...` instead of skipping recent crossings.
   - `computeResults()` and `TimingConsole` ignore pre-gun staging sightings earlier than `waveStartTime - 2000 ms` (`DEFAULT_PRE_GUN_START_GRACE_MS`), allowing a runner's real post-gun crossing to record cleanly even if they walked near the mat during warmup.
3. **Authenticated Fetch SSE + Micro-Batched Queue (`rfidStream.ts`, `offlineScanQueue.ts`, `server.ts`)**:
   - `TimingConsole` consumes `/api/rfid-events/stream` over `authenticatedFetch()` (with 400 ms polling fallback), validates bursts via $O(1)$ maps, writes once to IndexedDB + `/api/chip-reads/batch` (`local_chip_reads.ndjson` WAL), and coalesces Firestore `writeBatch(50)` commits.
4. **4-State Start Roll Call Reconciliation (`StartRollCallPanel.tsx`)**:
   - Distinguishes **Started** (green), **In corral** (checked in pre-start via `MobileCheckInPanel`, gun fallback ready), **On course (gun)** (missed start mat, confirmed active on course), and **Pending**.
   - Provides a one-click **Recover Start Window** button to replay `[waveStartTime - 5000 ms, now]` from the local RFID WAL idempotently.

### Race-Day Operator Checklist

1. **T-45 min (Corral Check-In)**: Staff scan runner bib QRs in **Mobile Check-In** (`MobileCheckInPanel`) as runners enter the holding corral. This proves attendance at ~0.5 runners/s with zero start-line crowding.
2. **T-10 min (Hardware Prep)**: Close the vendor utility, open **RacePulse Timing Station**, select **Mass Start + Mat (750 ms, ANT1-ANT4)**, click **Start bridge**, and verify `ANT1-ANT4` turn green with a single test tag. Keep runners behind the 3-5 m holding line.
3. **T-5 sec (Pre-Gun Clear)**: Click **Clear dedupe (pre-gun)** in Timing Station so any stray test or marshal tag sightings are wiped right before the horn.
4. **T-0 (Gun Start)**: Click **Start `<Distance>` & Arm RFID** in **Start Roll Call**. `TimingConsole` opens **Record Splits** at `Start`, arms VF-787P, streams live crossings via SSE, and retroactively sweeps the trailing 5 seconds.
5. **T+3 min (Reconciliation)**: Check **Start Roll Call**. If any runner appears **In corral** or **On course (gun)** due to a late tag delivery or temporary station pause, click **Recover Start Window** on that wave card to replay raw WAL crossings.
6. **Before First Finishers**: Switch Timing Station back to **Finish Line (4000 ms, ANT1-ANT2)** (or keep `ANT3` mat active as Finish if desired), stop/start bridge if changing antennas, switch Timing Console to **Finish**, and arm Finish.

---

## 5. Verified Peer-Reviewed Literature Sources

Literature retrieved using the `literature-search-openalex` and `literature-search-arxiv` skills (always review OpenAlex terms at https://help.openalex.org/, arXiv API terms at https://info.arxiv.org/help/api/index.html, and individual paper licenses):

1. Peckover, S., Raineri, A., & Scanlan, A. T. (2022). *Implementation of Congestion-Related Controls Improves Runner Density, Flow Rate, Perceived Safety, and Satisfaction during an Australian Running Event*. Sports, 10(9), 132. https://doi.org/10.3390/sports10090132
2. Bain, N., & Bartolo, D. (2019). *Dynamic response and hydrodynamics of polarized crowds*. Science. https://doi.org/10.1126/science.aat9891
3. Jena, P., & Mishra, S. (2023). *Polarised crowd in motion: insights into statistical and dynamical behavior*. arXiv:2310.13609v2. https://arxiv.org/pdf/2310.13609v2
4. Haghani, M., Coughlan, M., & Crabb, B. (2023). *A roadmap for the future of crowd safety research and practice: Introducing the Swiss Cheese Model of Crowd Safety and the imperative of a Vision Zero target*. Safety Science. https://doi.org/10.1016/j.ssci.2023.106292
5. Immerzeel, F. J. C. (2012). *How to optimize a RFID UHF System for Mass Sports Timing*. Delft University of Technology. https://openalex.org/W1721799404
6. Lee, S.-R., Joo, S.-D., & Lee, C.-W. (2005). *An enhanced dynamic framed slotted ALOHA algorithm for RFID tag identification*. IEEE MobiQuitous. https://doi.org/10.1109/mobiquitous.2005.13
7. Eom, J.-B., & Lee, T.-J. (2010). *Accurate tag estimation for dynamic framed-slotted ALOHA in RFID systems*. IEEE Communications Letters. https://doi.org/10.1109/lcomm.2010.01.091378
8. Su, J., Liu, K., & Chen, H. (2017). *A time-efficient frame size adjustment based approach for RFID anti-collision*. arXiv:1712.05122v2. https://arxiv.org/pdf/1712.05122v2
9. Salah, H., Ahmed, H. A., & Robert, J. (2015). *A Time and Capture Probability Aware Closed Form Frame Slotted ALOHA Frame Length Optimization*. IEEE Communications Letters. https://doi.org/10.1109/lcomm.2015.2477995
10. Wang, H., Pang, S., & Zhang, H. (2018). *ALOHA Based Anti-Collision Algorithm for RFID Tag Identification Under Capture Environment*. IEEE SmartIoT. https://doi.org/10.1109/smartiot.2018.00-15
11. Akyildiz, T., Gooty, S. A., & Mahdavifar, H. (2026). *Multi-Tag Collision Recovery in UHF-RFID Using Self-Attention Decoding*. arXiv:2608.17216v1. https://arxiv.org/pdf/2608.17216v1
12. Muehlmann, U., Manzi, G., & Wiednig, G. (2009). *Modeling and Performance Characterization of UHF RFID Portal Applications*. IEEE Transactions on Microwave Theory and Techniques. https://doi.org/10.1109/tmtt.2009.2022891
13. Švanda, M., & Polívka, M. (2007). *Dualband wearable UHF RFID antenna*. EuCAP. https://doi.org/10.1049/ic.2007.1546
14. Ziai, M. A., & Batchelor, J. C. (2010). *UHF RFID tag antenna design for on-body applications*. LAPC. https://doi.org/10.1109/lapc.2010.5666178
15. Hasani, M., Lohan, E. S., & Sydanheimo, L. T. (2014). *Path-loss model of embroidered passive RFID tag on human body for indoor positioning applications*. IEEE RFID-TA. https://doi.org/10.1109/rfid-ta.2014.6934222
16. Tajin, M. A. S., Amanatides, C. E., & Dion, G. (2021). *Passive UHF RFID-Based Knitted Wearable Compression Sensor*. IEEE Internet of Things Journal. https://doi.org/10.1109/jiot.2021.3068198
17. Paramasivam, D., Dewan, R., & Yeow, Y. K. (2024). *On-body Read Range Enhancement of Commercial UHF RFID Tag with Split Ring Resonator (SRR)*. IEEE APACE. https://doi.org/10.1109/apace62360.2024.10877316
