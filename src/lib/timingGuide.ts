import type { TimingConsoleMode } from './timingWorkspaces';

export type TimingGuideSectionId =
  | 'pre-race'
  | 'start-line'
  | 'live-timing'
  | 'results'
  | 'lifecycle'
  | 'tools';

export type TimingGuideJumpTarget =
  | { kind: 'mode'; mode: TimingConsoleMode; label: string }
  | { kind: 'diagnostics'; label: string }
  | { kind: 'spool'; label: string }
  | { kind: 'sandbox'; label: string };

export interface TimingGuideEntry {
  id: string;
  sectionId: TimingGuideSectionId;
  title: string;
  summary: string;
  whenToUse: string;
  keyPoints: string[];
  permissionHint?: string;
  requiresPaymentsPermission?: boolean;
  requiresScanPermission?: boolean;
  keywords: string[];
  jumpTarget?: TimingGuideJumpTarget;
}

export interface TimingGuideSection {
  id: TimingGuideSectionId;
  title: string;
  shortLabel: string;
  description: string;
  entries: TimingGuideEntry[];
}

export interface TimingKeyboardShortcut {
  keys: string;
  action: string;
  scope: string;
}

export const TIMING_GUIDE_SECTIONS: readonly TimingGuideSection[] = [
  {
    id: 'pre-race',
    title: 'Before Race',
    shortLabel: 'Pre-Race',
    description: 'Prepare runners, bibs, RFID chips, check-ins, payments, and chute antenna calibration before gun start.',
    entries: [
      {
        id: 'roster-list',
        sectionId: 'pre-race',
        title: 'Roster & Printable List',
        summary: 'Search the race roster, filter by distance or check-in state, sort by bib, name, or registration date, and export a printable Roster PDF.',
        whenToUse: 'Before race morning or at the registration desk to verify entrants and print start lists.',
        keyPoints: [
          'Search by bib number or runner name, and filter by distance or check-in status.',
          'Sort ascending or descending by bib number, full name, or registration timestamp.',
          'Download a formatted Roster PDF grouped by distance for race-day reference.',
        ],
        keywords: ['roster', 'pdf', 'export', 'search', 'filter', 'sort', 'participants'],
        jumpTarget: { kind: 'mode', mode: 'roster', label: 'Open Roster' },
      },
      {
        id: 'consecutive-entries',
        sectionId: 'pre-race',
        title: 'Consecutive Entries Linking',
        summary: 'Link back-to-back entries (such as 5K Solo into 5K Duo) so the second bib starts its race clock when the previous bib finishes.',
        whenToUse: 'During pre-race setup for multi-stage runners carrying separate bibs and chips.',
        keyPoints: [
          'Choose the next entry bib and select which earlier bib finishes before it starts.',
          'Use separate physical bibs and RFID chips for each entry.',
          'Entry links automatically lock once the bib records timing reads or the race completes.',
        ],
        permissionHint: 'Requires roster.edit permission.',
        keywords: ['consecutive', 'entry sequence', 'relay', 'back-to-back', 'link'],
        jumpTarget: { kind: 'mode', mode: 'roster', label: 'Open Roster' },
      },
      {
        id: 'assign-chips',
        sectionId: 'pre-race',
        title: 'Assign Chips, Add Runner & Bulk Import',
        summary: 'Bind UHF RFID EPC tags to bibs, mark kit claims, quick-edit runner or Free Slot details, add walk-ins, or import CSV/Excel rosters.',
        whenToUse: 'During kit claiming and race-pack prep to pair physical chips and fix registration typos.',
        keyPoints: [
          'Scan or type a bib number, then scan the RFID chip EPC with your desktop keyboard reader to bind them.',
          'Edit runner names, bibs, shirt sizes, distances, and Free Slot details inline.',
          'Switch to Add Runner for walk-in entries or Import Roster for spreadsheet uploads.',
        ],
        permissionHint: 'Chip binding requires roster.chips; runner edits require roster.edit or roster.bibs.',
        keywords: ['chips', 'epc', 'assign', 'kit claimed', 'free slot', 'add runner', 'import', 'csv', 'excel'],
        jumpTarget: { kind: 'mode', mode: 'assign', label: 'Open Assign Chips' },
      },
      {
        id: 'checkin-tracker',
        sectionId: 'pre-race',
        title: 'Check-In Tracker',
        summary: 'Record venue attendance and kit release on phone or desktop via search or Camera QR, with optional +30m Mandatory Gear penalty flags and CSV export.',
        whenToUse: 'At combined kit claim and bag drop desks or separate race-morning entry gates before runners enter the corral.',
        keyPoints: [
          'By default, Check-in marks the runner checked in and claims their kit in one tap; open Station settings to switch to Separate stations with independent Claim kit and Check in buttons.',
          'Writes attendance strictly to the Check-In checkpoint so mobile staff never accidentally create Start or Finish splits.',
          'Flag missing mandatory gear (+00:30:00 penalty with item notes) or undo mistaken check-ins.',
        ],
        keywords: ['check-in', 'checkin', 'kit claim', 'station settings', 'mobile', 'qr', 'attendance', 'mandatory gear', 'csv', 'undo'],
        jumpTarget: { kind: 'mode', mode: 'mobile-checkin', label: 'Open Check-In Tracker' },
      },
      {
        id: 'payments-verification',
        sectionId: 'pre-race',
        title: 'Payments Verification',
        summary: 'Review pending and paid totals across distances, inspect payment references, and confirm verified manual GCash, bank, or cash payments.',
        whenToUse: 'Before kit release to verify manual registrations before assigning timing chips.',
        keyPoints: [
          'Inspect summary totals for Paid and Pending registrations.',
          'Search by runner name, bib number, or payment reference code.',
          'Confirm manual payments only after verifying the actual transfer or cash receipt.',
        ],
        permissionHint: 'Visible to accounts with payment.confirm or revenue.view.',
        requiresPaymentsPermission: true,
        keywords: ['payments', 'gcash', 'manual', 'paid', 'pending', 'revenue', 'reference'],
        jumpTarget: { kind: 'mode', mode: 'payments', label: 'Open Payments' },
      },
      {
        id: 'zone-test',
        sectionId: 'pre-race',
        title: 'Test Chip & Audio Calibration',
        summary: 'Verify VF-787P chute antenna zones with live SSE test sightings, stereo Geiger-counter audio feedback, solo/mute controls, and EPC lock.',
        whenToUse: 'Before gun start while walking a test bib through Pre-Chute, Finish Mat, and Post-Chute antennas.',
        keyPoints: [
          'Monitors all 8 antennas (Pre-Chute Left/Right, Finish Mat 1 to 4, Post-Chute Left/Right) with peak RSSI meters.',
          'Uses stereo pan and pitch cues so one person walking the chute hears signal strength without watching the screen.',
          'Lock a single test EPC to ignore nearby stray tags and verify the 3-stage walk checklist.',
        ],
        keywords: ['test chip', 'audio', 'antenna', 'rssi', 'geiger', 'vf-787p', 'zone', 'calibration', 'chute'],
        jumpTarget: { kind: 'mode', mode: 'zone-test', label: 'Open Test Chip & Audio' },
      },
    ],
  },
  {
    id: 'start-line',
    title: 'Start Line',
    shortLabel: 'Start Line',
    description: 'Manage wave gun clocks, T-5s RFID auto-arm automation, corral starts, and station backup log recovery.',
    entries: [
      {
        id: 'wave-gun-clocks',
        sectionId: 'start-line',
        title: 'Distance Wave Starts & Gun Clocks',
        summary: 'Fire immediate gun starts or schedule future start times independently per distance wave, edit verified gun times, or reset waves.',
        whenToUse: 'Before and at the exact moment each distance wave leaves the start line.',
        keyPoints: [
          'Fire Start Now to stamp the official wave gun clock, or schedule a future start countdown.',
          'Free Slots automatically inherit the gun clock of their matching distance and division.',
          'Edit a verified gun time later if needed; individual chip-start splits stay intact.',
        ],
        permissionHint: 'Starting waves requires timing.start; editing or resetting active clocks requires timing.reset.',
        keywords: ['gun start', 'wave', 'clock', 'schedule', 'countdown', 'standby', 'free slot'],
        jumpTarget: { kind: 'mode', mode: 'rollcall', label: 'Open Start Line' },
      },
      {
        id: 'wave-settings-drawer',
        sectionId: 'start-line',
        title: 'Wave Automation Rules (Settings Drawer)',
        summary: 'Configure per-wave gun schedule, pre-start ready lead, Start RFID auto-arm lead, late-start flag cutoff, and Finish auto-arm rules.',
        whenToUse: 'Before scheduled wave starts to automate mat switching without manual clicks.',
        keyPoints: [
          'Click the gear button on any wave card to open its scoped Wave Settings drawer.',
          'Set Pre-Start Lead (minutes) and Start RFID Auto-Arm Lead (default T-5s before gun fire).',
          'Set Late Flag Threshold (minutes), automatic Finish Line arming after the late window, and optional Min Finish Floor.',
        ],
        keywords: ['wave settings', 'auto-arm', 't-5s', 'late window', 'finish floor', 'automation', 'drawer'],
        jumpTarget: { kind: 'mode', mode: 'rollcall', label: 'Open Wave Controls' },
      },
      {
        id: 'start-rollcall-corral',
        sectionId: 'start-line',
        title: 'Start Roll-Call, Corral Start & Log Recovery',
        summary: 'Track corral readiness, bulk-start checked-in corral runners at gun time, start individual missed bibs, or replay missed reads from the station log.',
        whenToUse: 'Right after the gun fires to verify who crossed the start mat and recover missed tags.',
        keyPoints: [
          'Filter the start checklist by wave and status (All, Started, Finished, Corral, Pending).',
          'Use Start Corral to apply official wave gun time to checked-in runners without a mat scan.',
          'Use Recover Start Window to replay missed Start sightings from the local Timing Station backup log.',
        ],
        keywords: ['roll call', 'corral', 'backup log', 'recover start window', 'missed start', 'checklist'],
        jumpTarget: { kind: 'mode', mode: 'rollcall', label: 'Open Start Roll-Call' },
      },
    ],
  },
  {
    id: 'live-timing',
    title: 'Live Timing',
    shortLabel: 'Live Timing',
    description: 'Operate active checkpoints, record keyboard/QR/RFID scans, resolve anomalies, and correct live splits.',
    entries: [
      {
        id: 'station-capture-source',
        sectionId: 'live-timing',
        title: 'Race Day Station & Capture Source',
        summary: 'Select the active checkpoint, switch between Keyboard and VF-787P Bridge capture, Arm or Pause RFID reading, and toggle Shared Chute routing.',
        whenToUse: 'Whenever staffing a timing checkpoint or switching a shared start/finish gantry between phases.',
        keyPoints: [
          'Selecting a different checkpoint automatically pauses live RFID input so stray tags never land on the wrong split.',
          'Use Keyboard for USB HID wedge scanners or manual entry; use VF-787P Bridge for live LAN UHF reader streams.',
          'Enable Shared Chute Auto-Route when Start and Finish share the same mat so reads route by each runner wave clock.',
        ],
        keywords: ['station', 'checkpoint', 'keyboard', 'vf-787p', 'bridge', 'arm', 'pause', 'shared chute'],
        jumpTarget: { kind: 'mode', mode: 'record', label: 'Open Live Timing' },
      },
      {
        id: 'capture-terminal-qr',
        sectionId: 'live-timing',
        title: 'Capture Terminal, Camera QR & Gear Penalty Flag',
        summary: 'Enter or scan bibs/chips with live runner suggestions, open the Camera Bib QR Scanner (F4), and flag +30m gear penalties on scan.',
        whenToUse: 'During live crossings for manual backup, camera QR timing, or flagging missing mandatory gear.',
        keyPoints: [
          'Press F2 to jump focus straight to the scan input, or F4 to open the Camera Bib QR Scanner.',
          'Type part of a bib number or name to tap-fill the matching runner before recording.',
          'Check Without Mandatory Gear (+30 mins) to attach a penalty and missing-item note to the next scan without altering raw timestamps.',
        ],
        keywords: ['capture', 'f2', 'f4', 'camera', 'qr', 'bib', 'gear penalty', 'autocomplete', 'manual'],
        jumpTarget: { kind: 'mode', mode: 'record', label: 'Open Capture Terminal' },
      },
      {
        id: 'reads-results-swap-undo',
        sectionId: 'live-timing',
        title: 'Recent Reads, Live Results & Time Corrections',
        summary: 'Monitor incoming reads and live provisional standings, Switch swapped times between two runners, Undo mistaken reads, or Dequeue finishers.',
        whenToUse: 'During live timing whenever two runners cross side-by-side or a stray tag triggers a false read.',
        keyPoints: [
          'Click Switch on a read (or finish result) and tap Swap here on another runner at the same checkpoint to swap their timestamps atomically.',
          'Click Undo on a recent read to remove an accidental scan while preserving all other splits.',
          'Click Dequeue on a live finish result to return the runner to active course status so they can re-scan at the line.',
        ],
        permissionHint: 'Undo and Switch require timing.correct; Dequeue requires timing.correct or timing.scan while live.',
        keywords: ['recent reads', 'live results', 'switch', 'swap', 'undo', 'dequeue', 'reinstate', 'correction'],
        jumpTarget: { kind: 'mode', mode: 'record', label: 'Open Live Feeds' },
      },
      {
        id: 'exceptions-unmatched',
        sectionId: 'live-timing',
        title: 'Exceptions to Review & Unmatched RFID Tags',
        summary: 'Review scan flags (Late without Start, Missing Check-In, Out of Order) and match unknown RFID chip tags to runners.',
        whenToUse: 'Whenever the Exceptions badge shows flagged crossings or unassigned chips hit the mat.',
        keyPoints: [
          'Approve with Gun Time assigns the runner wave gun start; Backfill Start or Backfill Check-In lets you enter an exact verified timestamp.',
          'Mark DQ moves verified course violations out of official rankings.',
          'Unmatched RFID Reads lets you bind an unknown tag to a runner and record the crossing at its exact original timestamp.',
        ],
        keywords: ['exceptions', 'inbox', 'unmatched', 'epc', 'late without start', 'missing checkin', 'out of order', 'backfill'],
        jumpTarget: { kind: 'mode', mode: 'record', label: 'Open Live Timing' },
      },
    ],
  },
  {
    id: 'results',
    title: 'Results & Broadcast',
    shortLabel: 'Results',
    description: 'Audit official standings, manage penalties or DQs, export reports/certificates, and run TV broadcast screens.',
    entries: [
      {
        id: 'rankings-folders-filters',
        sectionId: 'results',
        title: 'Official Rankings Folders & Filters',
        summary: 'Browse ranked finishers grouped by distance, overall division, and age categories, or isolate Flagged, Over Cut-Off DNF, and DQ runners.',
        whenToUse: 'During and after the race to verify podium places and category winners.',
        keyPoints: [
          'Switch view filters between All Finishers, Flagged, DNF / Cut-Off, and Invalidated (DQ).',
          'Filter by specific distances and age categories or search by bib or runner name.',
          'Solo Male/Female overall folders and age-category standings update automatically from verified splits.',
        ],
        keywords: ['rankings', 'folders', 'podium', 'age category', 'dnf', 'cutoff', 'flagged', 'dq'],
        jumpTarget: { kind: 'mode', mode: 'rankings', label: 'Open Rankings' },
      },
      {
        id: 'finisher-management',
        sectionId: 'results',
        title: 'Finisher Management (Gear Penalty, Dequeue, DQ & Quick Edit)',
        summary: 'Apply or clear +30m Mandatory Gear penalties, choose whether penalties affect cut-off, Dequeue/Restore finishers, Mark DQ, or Quick-Edit runners.',
        whenToUse: 'When race officials issue gear penalties, reinstate corrected finishes, or update Free Slot names post-finish.',
        keyPoints: [
          'Open Manage on any finisher row to apply or clear +00:30:00 gear penalties without overwriting raw RFID timestamps.',
          'Toggle whether gear penalties push borderline runners into Over Cut-Off (DNF) or adjust rank time only.',
          'Dequeue removes a false finish and keeps a quick Restore card; Quick Edit updates runner or Free Slot details.',
        ],
        keywords: ['manage finisher', 'gear penalty', 'cutoff', 'dequeue', 'restore', 'dq', 'reinstate', 'quick edit'],
        jumpTarget: { kind: 'mode', mode: 'rankings', label: 'Open Rankings' },
      },
      {
        id: 'exports-broadcast-screen',
        sectionId: 'results',
        title: 'Exports, Certificates & Live Broadcast Screen',
        summary: 'Export CSV or PDF ranking reports, generate individual Finisher Certificates, set Finish Review Window delay, and launch fullscreen TV rankings.',
        whenToUse: 'For awarding ceremonies, finisher booths, and spectator LED screens.',
        keyPoints: [
          'Download official Rankings CSV or printable PDF reports filtered to the selected division or full race.',
          'Download individual Finisher Certificates directly from any eligible finisher row.',
          'Click Present Live Screen for fullscreen broadcast mode; press H or ? inside broadcast for distance shortcuts.',
        ],
        keywords: ['csv', 'pdf', 'certificate', 'broadcast', 'tv', 'live screen', 'review window', 'export'],
        jumpTarget: { kind: 'mode', mode: 'rankings', label: 'Open Results & Broadcast' },
      },
    ],
  },
  {
    id: 'lifecycle',
    title: 'Race Header & Lifecycle',
    shortLabel: 'Lifecycle',
    description: 'Switch active races, monitor multi-wave header clocks, publish final standings, or reopen completed races.',
    entries: [
      {
        id: 'race-switcher-header-clocks',
        sectionId: 'lifecycle',
        title: 'Race Switcher, Status Popover & Multi-Wave Clocks',
        summary: 'Switch between active races, inspect runner/check-in/finisher totals from the status popover, and monitor or quick-start wave clocks in the header.',
        whenToUse: 'At any time while timing multi-distance events or switching across scheduled race days.',
        keyPoints: [
          'Use the top-left Race selector or Back arrow to switch between races in your scope.',
          'Click the Status pill beside the race selector for a quick summary of runners, check-ins, finishes, and Public Hub mode.',
          'Click the header Gun Clocks widget to see all waves, readiness badges, and 1-tap Start buttons for standby waves.',
        ],
        keywords: ['race switcher', 'status', 'header', 'gun clocks', 'multi-wave', 'public hub'],
        jumpTarget: { kind: 'mode', mode: 'record', label: 'Go to Live Timing' },
      },
      {
        id: 'finish-republish-reopen',
        sectionId: 'lifecycle',
        title: 'Finish Race, Republish & Reopen Timing',
        summary: 'Lock timing and publish final official results to Done Races, republish post-race edits, or reopen timing for verified corrections.',
        whenToUse: 'When the final finishers cross or after post-race corrections on a completed event.',
        keyPoints: [
          'Finish race pauses RFID scanning, closes registration, and publishes the final official results snapshot.',
          'Republish pushes post-race edits (such as updated Free Slot names or reinstated runners) to the public results page.',
          'Reopen timing unlocks scans and split corrections while keeping public registration closed.',
        ],
        permissionHint: 'Finish requires timing.finish and results.publish; Reopen requires timing.reopen.',
        keywords: ['finish race', 'republish', 'reopen', 'publish', 'done races', 'lock', 'complete'],
        jumpTarget: { kind: 'mode', mode: 'rankings', label: 'Review Results First' },
      },
    ],
  },
  {
    id: 'tools',
    title: 'Tools, Diagnostics & Sandbox',
    shortLabel: 'Tools & Sandbox',
        description: 'Inspect network and queue health, recover offline Timing Station spools safely, and practice in Practice Mode.',
    entries: [
      {
        id: 'diagnostics-offline-queue',
        sectionId: 'tools',
        title: 'Technical Diagnostics & Offline Sync Queue',
        summary: 'Monitor LAN server and RFID Bridge links, scan queue counts, offline browser scan queue, and live results size.',
        whenToUse: 'When verifying hardware readiness, troubleshooting connection drops, or flushing queued offline scans.',
        keyPoints: [
          'Shows live LAN Server and RFID Bridge connectivity plus Scan Queue waiting, processed, and dropped counters.',
          'Displays locally queued browser scans waiting to sync with a one-click Sync now action.',
          'Tracks Live Results document size against the 1024 KB cloud limit.',
        ],
        keywords: ['diagnostics', 'lan', 'bridge', 'offline', 'sync', 'scan queue', 'size', 'queue', 'tools'],
        jumpTarget: { kind: 'diagnostics', label: 'Open Tools & Diagnostics' },
      },
      {
        id: 'spool-transfer',
        sectionId: 'tools',
        title: 'Read-Only Spool Transfer',
        summary: 'Import queued scans from the local Timing Station spool, dead-letter file, station backup log, or uploaded .ndjson/.jsonl backup without deleting source files.',
        whenToUse: 'After an internet outage, browser reload, or station transfer to recover every buffered crossing.',
        keyPoints: [
          'Reads station spool and backup log files non-destructively so original backup logs stay intact on disk.',
          'Choose earliest or latest duplicate handling and tune intermediate checkpoint deduplication windows.',
          'Routes unknown tags to Unmatched RFID Reads at original crossing times and exports a recovery Audit CSV.',
        ],
        permissionHint: 'Requires timing.scan permission.',
        requiresScanPermission: true,
        keywords: ['spool', 'backup log', 'dead letter', 'ndjson', 'jsonl', 'transfer', 'recover', 'backup', 'import'],
        jumpTarget: { kind: 'spool', label: 'Open Spool Transfer' },
      },
      {
        id: 'testing-mode-sandbox',
        sectionId: 'tools',
        title: 'Practice Mode (Sandbox)',
        summary: 'Run an isolated rehearsal session where live race updates and public results publishing stay locked.',
        whenToUse: 'Before race day to rehearse wave auto-arming, clock speedups, and exception review with zero production risk.',
        keyPoints: [
          'All practice scans and wave starts stay isolated in a temporary practice session.',
          'Accelerate the virtual clock (1x, 10x, 60x) or jump +1m, +5m, and +10m to test T-5s arming and late windows.',
          'Fire simulated gun starts and test normal, missing check-in, late without start, or out of order runs.',
        ],
        permissionHint: 'Requires timing.scan permission.',
        requiresScanPermission: true,
        keywords: ['test mode', 'practice mode', 'sandbox', 'dry-run', 'simulate', 'clock speed', 'inject', 'training'],
        jumpTarget: { kind: 'sandbox', label: 'Toggle Practice Mode' },
      },
    ],
  },
];

export const TIMING_KEYBOARD_SHORTCUTS: readonly TimingKeyboardShortcut[] = [
  { keys: 'F2', action: 'Focus the bib or chip scan input', scope: 'Live Timing' },
  { keys: 'F4', action: 'Open the Camera Bib QR Scanner', scope: 'Live Timing' },
  { keys: '?', action: 'Open this Timing Console Guide', scope: 'Any Timing Workspace' },
  { keys: 'Esc', action: 'Close active drawer, popover, or modal', scope: 'Any Timing Workspace' },
];

export function resolveGuideSectionForMode(mode: TimingConsoleMode): TimingGuideSectionId {
  switch (mode) {
    case 'roster':
    case 'assign':
    case 'mobile-checkin':
    case 'payments':
    case 'zone-test':
      return 'pre-race';
    case 'rollcall':
      return 'start-line';
    case 'record':
      return 'live-timing';
    case 'rankings':
      return 'results';
  }
}

export function getAllTimingGuideEntries(): TimingGuideEntry[] {
  return TIMING_GUIDE_SECTIONS.flatMap((section) => section.entries);
}

export function filterTimingGuideEntries(
  entries: readonly TimingGuideEntry[],
  query: string,
  sectionId: TimingGuideSectionId | 'all',
): TimingGuideEntry[] {
  const normalizedQuery = query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (!normalizedQuery && sectionId !== 'all' && entry.sectionId !== sectionId) {
      return false;
    }
    if (!normalizedQuery) return true;
    const haystack = [
      entry.title,
      entry.summary,
      entry.whenToUse,
      entry.permissionHint || '',
      ...entry.keyPoints,
      ...entry.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}
