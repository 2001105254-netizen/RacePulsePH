# Review Notes: RacePulsePH Bukidnon Hybrid GPS & RFID Cinematic Demo

## Creative Calls
- Built a **74.0-second, 4-Act compilation trailer** (12 modular sub-compositions in `compositions/s01-bukidnon.html` through `compositions/s10-outro.html`) inspired by League of Legends' *"Warriors"* (`fmI_Ndrxy14`), synced mathematically to the measured RMS energy curve of Scott Buckley's *"Shoulders of Giants"* (CC-BY 4.0, trimmed `284s-358s`, normalized to `-15 LUFS / -1.5 dBTP`).
- Included all requested user scenes and technical specifics:
  - Opening Bukidnon Highlands left-pan (`s01`) -> mist-curtain wipe to start-line trail boots (`s02`) -> upward footstrike match-cut to side-to-shoulder smirk and launch (`s03`).
  - Dedicated hardware architecture showcase (`s04`): **Race Bib `#5-001`**, **4 UHF RFID panel antennas** (2 left, 2 right), **vivid Royal Blue RFID timing mat**, animated RF wave arcs, and glowing crimson GPX mountain link.
  - 3-beat female runner mountain resilience centerpiece (`s05a` tight side-view mid-gasp with breath mist -> `s05b` upper-camera subtle eye smile with golden iris light bloom -> `s05c` dramatic zoom-out through **two towering Bukidnon pine trees** on the exact `-12.4 dB` orchestral explosion at `t=34.0s`).
  - Stormy uphill GPS checkpoint surge (`s06`) triggering `CP 1 (0.19 km)`, `CP 2 (0.54 km)`, and `CP 3 (0.71 km)` -> **5-person RacePulsePH Timing Station team** (`s07`: Layout Designer, 2 Developers, Assistant in backwards cap cheering at the 4-antenna blue-mat gate, and The Boss) -> verified real RacePulsePH Live Map (`s08`) -> Kaamulan finish-arch slow-mo burst (`s09`, `-13.6 dB` peak at `t=62.0s`) -> real verified `6/6` Runner Pass & weathered `RP` brand finale (`s10`).

## Measured & Visual Checks
- `hyperframes check --json` (592 sampled frames): `RUNTIME 0 err/0 warn`, `LAYOUT 0 err/0 warn`, `CONTRAST 0 err/0 warn`, `CRAFT 0 err/0 warn`, `AUDIO 0 err/0 warn`, `LINT 0 err` (`1` non-blocking line-count hint on root `index.html`).
- Inspected `review-beats-1.jpg`, `review-beats-2.jpg`, `review-phone-1.jpg`, `review-phone-2.jpg`, and cut seams (`review-seam-01`, `11`, `19`).
- **P1 fixes applied after visual review**:
  - `t=3.4s · s01-bukidnon`: resized hero title to `72px` across `1536px` safe width to eliminate the orphan `"YOU"` line wrap.
  - `t=6.3s · s01->s02`: feathered `#s01-mist-wipe` with `blur(28px)` (removing the hard dark edge) and synced `s02-boots` with a `clip-path: inset()` right-to-left curtain reveal so mist wipes cleanly into the boots.
  - `t=20.0s · s04-hardware`: compacted the 4 hardware pills to `bottom: 48px` so the vivid Royal Blue RFID mat stays unobstructed.
  - `t=47.7s · s07-team-station`: tightened pan travel (`x: 28 -> -24`, `scale: 1.08 -> 1.01`) and lowered the crew bar to `bottom: 52px` so all 5 team members (including The Boss on the right) remain 100% framed from frame 1.
- **What was measured, not heard**: Audio loudness, clipping, peak timing, and non-silent spans were measured programmatically via `ffprobe`, `ffmpeg`, and `hyperframes audio --json`; human ear verification is recommended after download.

## Weakest Shot & Future Upgrade
- Because Kling AI account credits were `0.0` during this pass, character motion uses 2.5D Fortiche keyframes + deterministic Canvas 2D FX rather than full frame-by-frame character limb/facial animation. Once Kling AI credits are topped up, each scene's static `<img>` plate can be swapped 1:1 for a Kling 4.0 `<video muted playsinline>` clip inside `compositions/sXX-*.html` while preserving all 10 transitions, HUD overlays, SFX, and score sync intact.
