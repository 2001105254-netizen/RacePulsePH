export const LOCAL_RUNTIME_WATCH_IGNORE: RegExp[] = [
  /[\\/]bridge_race_binding\.json(?:\..*\.tmp)?$/i,
  /[\\/]local_(?:orders|chip_reads|rfid_events|wave_starts|wave_timing_settings|live_positions|mesh_registry)\.(?:json|ndjson)(?:\..*\.tmp)?$/i,
  /[\\/]\.lan_(?:lease|beacon)\.key(?:\..*\.tmp)?$/i,
];

/** Returns true when a path points to a local Express runtime state file or its atomic temp file. */
export function isIgnoredLocalRuntimePath(filePath: string): boolean {
  return LOCAL_RUNTIME_WATCH_IGNORE.some((pattern) => pattern.test(filePath));
}
