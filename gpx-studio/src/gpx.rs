use crate::geo::recalculate_checkpoint_km;
use crate::model::{Checkpoint, CheckpointKind, ProjectDocument, RoutePoint};
use quick_xml::events::Event;
use quick_xml::reader::Reader;
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_GPX_BYTES: usize = 50 * 1024 * 1024;
pub const MAX_PROJECT_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_ROUTE_POINTS: usize = 250_000;
pub const MAX_RECENT_FILES: usize = 12;

#[derive(Debug, Clone)]
pub struct ParsedGpx {
    pub route_name: String,
    pub description: String,
    pub points: Vec<RoutePoint>,
    pub checkpoints: Vec<Checkpoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentFileEntry {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub opened_at_ms: u64,
}

pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn local_name_ascii(raw: &[u8]) -> String {
    let text = std::str::from_utf8(raw).unwrap_or("");
    let local = text.rsplit(':').next().unwrap_or(text);
    local.to_ascii_lowercase()
}

pub fn validate_raw_gpx_security(xml: &str) -> Result<(), String> {
    if xml.trim().is_empty() {
        return Err("GPX file is empty.".to_string());
    }
    if xml.len() > MAX_GPX_BYTES {
        return Err("GPX file exceeds the 50 MB limit.".to_string());
    }
    let upper = xml.to_ascii_uppercase();
    if upper.contains("<!DOCTYPE") || upper.contains("<!ENTITY") {
        return Err("Rejected GPX XML containing DOCTYPE or ENTITY declarations.".to_string());
    }
    Ok(())
}

pub fn parse_gpx(xml: &str) -> Result<ParsedGpx, String> {
    validate_raw_gpx_security(xml)?;

    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);

    let mut buf = Vec::with_capacity(4096);
    let mut saw_gpx_root = false;

    let mut route_name = String::new();
    let mut description = String::new();
    let mut trk_points: Vec<RoutePoint> = Vec::new();
    let mut rte_points: Vec<RoutePoint> = Vec::new();
    let mut checkpoints: Vec<Checkpoint> = Vec::new();

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum ActiveScope {
        None,
        Metadata,
        Track,
        Route,
        TrackPoint,
        RoutePoint,
        Waypoint,
    }

    let mut scope_stack: Vec<ActiveScope> = Vec::new();
    let mut current_tag = String::new();

    struct PendingPoint {
        lat: f64,
        lon: f64,
        ele: Option<f64>,
        name: String,
        cmt: String,
        desc: String,
        wpt_type: String,
    }

    let mut pending_pt: Option<PendingPoint> = None;

    let extract_lat_lon =
        |e: &quick_xml::events::BytesStart<'_>| -> Result<(f64, f64), String> {
            let mut lat: Option<f64> = None;
            let mut lon: Option<f64> = None;
            for attr in e.attributes() {
                let attr = attr.map_err(|err| format!("Malformed XML attribute: {err}"))?;
                let key = local_name_ascii(attr.key.as_ref());
                let val = attr
                    .unescape_value()
                    .map_err(|err| format!("Invalid attribute value: {err}"))?;
                if key == "lat" {
                    lat = val.trim().parse::<f64>().ok();
                } else if key == "lon" {
                    lon = val.trim().parse::<f64>().ok();
                }
            }
            let lat = lat.ok_or_else(|| "GPX point is missing valid lat attribute.".to_string())?;
            let lon = lon.ok_or_else(|| "GPX point is missing valid lon attribute.".to_string())?;
            if !lat.is_finite() || !lon.is_finite() || !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
                return Err(format!("GPX coordinate out of range: ({lat}, {lon})"));
            }
            Ok((lat, lon))
        };

    let mut cp_counter = 0usize;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::DocType(_)) => {
                return Err("Rejected GPX XML containing DOCTYPE declaration.".to_string());
            }
            Ok(Event::Start(ref e)) => {
                let tag = local_name_ascii(e.name().as_ref());
                match tag.as_str() {
                    "gpx" => {
                        saw_gpx_root = true;
                        scope_stack.push(ActiveScope::None);
                    }
                    "metadata" => scope_stack.push(ActiveScope::Metadata),
                    "trk" => scope_stack.push(ActiveScope::Track),
                    "rte" => scope_stack.push(ActiveScope::Route),
                    "trkpt" => {
                        let (lat, lon) = extract_lat_lon(e)?;
                        pending_pt = Some(PendingPoint {
                            lat,
                            lon,
                            ele: None,
                            name: String::new(),
                            cmt: String::new(),
                            desc: String::new(),
                            wpt_type: String::new(),
                        });
                        scope_stack.push(ActiveScope::TrackPoint);
                    }
                    "rtept" => {
                        let (lat, lon) = extract_lat_lon(e)?;
                        pending_pt = Some(PendingPoint {
                            lat,
                            lon,
                            ele: None,
                            name: String::new(),
                            cmt: String::new(),
                            desc: String::new(),
                            wpt_type: String::new(),
                        });
                        scope_stack.push(ActiveScope::RoutePoint);
                    }
                    "wpt" => {
                        let (lat, lon) = extract_lat_lon(e)?;
                        pending_pt = Some(PendingPoint {
                            lat,
                            lon,
                            ele: None,
                            name: String::new(),
                            cmt: String::new(),
                            desc: String::new(),
                            wpt_type: String::new(),
                        });
                        scope_stack.push(ActiveScope::Waypoint);
                    }
                    _ => {}
                }
                current_tag = tag;
            }
            Ok(Event::Empty(ref e)) => {
                let tag = local_name_ascii(e.name().as_ref());
                match tag.as_str() {
                    "trkpt" => {
                        let (lat, lon) = extract_lat_lon(e)?;
                        if trk_points.len() >= MAX_ROUTE_POINTS {
                            return Err("GPX track exceeds 250,000 points limit.".to_string());
                        }
                        trk_points.push(RoutePoint::new(lat, lon, None));
                    }
                    "rtept" => {
                        let (lat, lon) = extract_lat_lon(e)?;
                        if rte_points.len() >= MAX_ROUTE_POINTS {
                            return Err("GPX route exceeds 250,000 points limit.".to_string());
                        }
                        rte_points.push(RoutePoint::new(lat, lon, None));
                    }
                    "wpt" => {
                        let (lat, lon) = extract_lat_lon(e)?;
                        cp_counter += 1;
                        checkpoints.push(Checkpoint {
                            id: format!("wpt-{cp_counter}"),
                            name: format!("Checkpoint {cp_counter}"),
                            kind: CheckpointKind::Checkpoint,
                            lat,
                            lon,
                            ele: None,
                            route_km: None,
                            pass_number: None,
                            notes: String::new(),
                        });
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(ref e)) => {
                let text = e
                    .unescape()
                    .map_err(|err| format!("Failed decoding GPX text node: {err}"))?
                    .trim()
                    .to_string();
                if text.is_empty() {
                    buf.clear();
                    continue;
                }
                let active = scope_stack.last().copied().unwrap_or(ActiveScope::None);
                match active {
                    ActiveScope::TrackPoint | ActiveScope::RoutePoint | ActiveScope::Waypoint => {
                        if let Some(pt) = pending_pt.as_mut() {
                            match current_tag.as_str() {
                                "ele" => {
                                    if let Ok(ele) = text.parse::<f64>() {
                                        if ele.is_finite() {
                                            pt.ele = Some(ele);
                                        }
                                    }
                                }
                                "name" => pt.name = text,
                                "cmt" => pt.cmt = text,
                                "desc" => pt.desc = text,
                                "type" => pt.wpt_type = text,
                                _ => {}
                            }
                        }
                    }
                    ActiveScope::Track | ActiveScope::Route | ActiveScope::Metadata => {
                        if current_tag == "name" && route_name.is_empty() {
                            route_name = text;
                        } else if current_tag == "desc" && description.is_empty() {
                            description = text;
                        }
                    }
                    ActiveScope::None => {}
                }
            }
            Ok(Event::End(ref e)) => {
                let tag = local_name_ascii(e.name().as_ref());
                match tag.as_str() {
                    "trkpt" => {
                        if let Some(pt) = pending_pt.take() {
                            if trk_points.len() >= MAX_ROUTE_POINTS {
                                return Err("GPX track exceeds 250,000 points limit.".to_string());
                            }
                            trk_points.push(RoutePoint::new(pt.lat, pt.lon, pt.ele));
                        }
                        scope_stack.pop();
                    }
                    "rtept" => {
                        if let Some(pt) = pending_pt.take() {
                            if rte_points.len() >= MAX_ROUTE_POINTS {
                                return Err("GPX route exceeds 250,000 points limit.".to_string());
                            }
                            rte_points.push(RoutePoint::new(pt.lat, pt.lon, pt.ele));
                        }
                        scope_stack.pop();
                    }
                    "wpt" => {
                        if let Some(pt) = pending_pt.take() {
                            cp_counter += 1;
                            let kind = CheckpointKind::from_gpx_type(&pt.wpt_type);
                            let name = if pt.name.trim().is_empty() {
                                format!("{} {}", kind.label(), cp_counter)
                            } else {
                                pt.name
                            };
                            let (pass_number, route_km) =
                                parse_comment_pass_and_km(&pt.cmt, &pt.desc);
                            checkpoints.push(Checkpoint {
                                id: format!("wpt-{cp_counter}"),
                                name,
                                kind,
                                lat: pt.lat,
                                lon: pt.lon,
                                ele: pt.ele,
                                route_km,
                                pass_number,
                                notes: pt.desc,
                            });
                        }
                        scope_stack.pop();
                    }
                    "gpx" | "metadata" | "trk" | "rte" => {
                        scope_stack.pop();
                    }
                    _ => {}
                }
                current_tag.clear();
            }
            Ok(Event::Eof) => break,
            Err(err) => {
                return Err(format!(
                    "Invalid GPX XML at byte {}: {err}",
                    reader.error_position()
                ));
            }
            _ => {}
        }
        buf.clear();
    }

    if !saw_gpx_root {
        return Err("File does not contain a valid <gpx> root element.".to_string());
    }

    let points = if !trk_points.is_empty() {
        trk_points
    } else {
        rte_points
    };

    recalculate_checkpoint_km(&points, &mut checkpoints);

    if route_name.is_empty() {
        route_name = "Imported Route".to_string();
    }

    Ok(ParsedGpx {
        route_name,
        description,
        points,
        checkpoints,
    })
}

fn parse_comment_pass_and_km(cmt: &str, desc: &str) -> (Option<u32>, Option<f64>) {
    let mut pass_number: Option<u32> = None;
    let mut route_km: Option<f64> = None;

    for raw in [cmt, desc] {
        for part in raw.split('|') {
            let trimmed = part.trim();
            let lower = trimmed.to_ascii_lowercase();
            if pass_number.is_none() {
                if let Some(rest) = lower.strip_prefix("pass ") {
                    if let Ok(val) = rest.trim().parse::<u32>() {
                        if val >= 1 {
                            pass_number = Some(val);
                        }
                    }
                }
            }
            if route_km.is_none() {
                if let Some(rest) = lower.strip_prefix("km ") {
                    if let Ok(val) = rest.trim().parse::<f64>() {
                        if val.is_finite() && val >= 0.0 {
                            route_km = Some(val);
                        }
                    }
                }
            }
        }
    }

    (pass_number, route_km)
}

fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn export_gpx(
    route_name: &str,
    description: &str,
    points: &[RoutePoint],
    checkpoints: &[Checkpoint],
) -> Result<String, String> {
    if points.len() < 2 {
        return Err("Add at least 2 route points before exporting GPX.".to_string());
    }

    let safe_name = if route_name.trim().is_empty() {
        "RacePulse Route"
    } else {
        route_name.trim()
    };

    let mut xml = String::with_capacity(points.len() * 64 + checkpoints.len() * 140 + 512);
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<gpx version=\"1.1\" creator=\"RacePulse GPX Studio (Native Rust)\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n");
    xml.push_str("  <metadata>\n");
    xml.push_str(&format!("    <name>{}</name>\n", escape_xml(safe_name)));
    if !description.trim().is_empty() {
        xml.push_str(&format!(
            "    <desc>{}</desc>\n",
            escape_xml(description.trim())
        ));
    }
    xml.push_str("  </metadata>\n");

    for cp in checkpoints {
        xml.push_str(&format!(
            "  <wpt lat=\"{:.6}\" lon=\"{:.6}\">\n",
            cp.lat, cp.lon
        ));
        if let Some(ele) = cp.ele.filter(|e| e.is_finite()) {
            xml.push_str(&format!("    <ele>{:.1}</ele>\n", ele));
        }
        xml.push_str(&format!("    <name>{}</name>\n", escape_xml(&cp.name)));
        let mut cmt_parts: Vec<String> = Vec::new();
        if let Some(km) = cp.route_km.filter(|v| v.is_finite() && *v >= 0.0) {
            cmt_parts.push(format!("KM {km:.2}"));
        }
        if let Some(pass) = cp.pass_number.filter(|&p| p >= 1) {
            cmt_parts.push(format!("Pass {pass}"));
        }
        if !cmt_parts.is_empty() {
            xml.push_str(&format!(
                "    <cmt>{}</cmt>\n",
                escape_xml(&cmt_parts.join(" | "))
            ));
        }
        if !cp.notes.trim().is_empty() {
            xml.push_str(&format!(
                "    <desc>{}</desc>\n",
                escape_xml(cp.notes.trim())
            ));
        }
        xml.push_str(&format!("    <type>{}</type>\n", cp.kind.gpx_type()));
        xml.push_str("  </wpt>\n");
    }

    xml.push_str("  <trk>\n");
    xml.push_str(&format!("    <name>{}</name>\n", escape_xml(safe_name)));
    xml.push_str("    <trkseg>\n");
    for pt in points {
        if let Some(ele) = pt.ele.filter(|e| e.is_finite()) {
            xml.push_str(&format!(
                "      <trkpt lat=\"{:.6}\" lon=\"{:.6}\"><ele>{:.1}</ele></trkpt>\n",
                pt.lat, pt.lon, ele
            ));
        } else {
            xml.push_str(&format!(
                "      <trkpt lat=\"{:.6}\" lon=\"{:.6}\" />\n",
                pt.lat, pt.lon
            ));
        }
    }
    xml.push_str("    </trkseg>\n");
    xml.push_str("  </trk>\n");
    xml.push_str("</gpx>\n");
    Ok(xml)
}

pub fn serialize_project(doc: &ProjectDocument) -> Result<String, String> {
    serde_json::to_string_pretty(doc)
        .map_err(|err| format!("Failed to serialize project JSON: {err}"))
}

pub fn parse_project(json_str: &str) -> Result<ProjectDocument, String> {
    if json_str.trim().is_empty() {
        return Err("Project file is empty.".to_string());
    }
    if json_str.len() > MAX_PROJECT_BYTES {
        return Err("Project file exceeds the 20 MB limit.".to_string());
    }
    let mut doc: ProjectDocument =
        serde_json::from_str(json_str).map_err(|err| format!("Invalid .rpgpx project JSON: {err}"))?;
    if doc.format != ProjectDocument::FORMAT_ID {
        return Err(format!("Unsupported project format: {}", doc.format));
    }
    recalculate_checkpoint_km(&doc.points, &mut doc.checkpoints);
    Ok(doc)
}

pub fn atomic_write_utf8(path: &Path, contents: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "Target file has no parent directory.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|err| format!("Unable to create output directory: {err}"))?;

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("route.gpx");
    let tmp_path = parent.join(format!(
        ".{file_name}.{}.{}.tmp",
        std::process::id(),
        now_unix_ms()
    ));

    {
        let mut file = File::create(&tmp_path)
            .map_err(|err| format!("Failed creating temporary file: {err}"))?;
        file.write_all(contents.as_bytes())
            .map_err(|err| format!("Failed writing temporary file: {err}"))?;
        file.sync_all()
            .map_err(|err| format!("Failed flushing temporary file: {err}"))?;
    }

    if let Err(rename_err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed finalizing atomic save: {rename_err}"));
    }

    Ok(())
}

pub fn sanitize_suggested_filename(raw: &str, ext: &str) -> String {
    let clean_ext = ext.trim_start_matches('.').to_ascii_lowercase();
    let stem: String = raw
        .trim()
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == ' ' {
                ch
            } else {
                '-'
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-")
        .trim_matches('-')
        .chars()
        .take(64)
        .collect();
    let stem = if stem.is_empty() {
        "racepulse-route".to_string()
    } else {
        stem
    };
    format!("{stem}.{clean_ext}")
}

pub fn app_data_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("RacePulseGpxStudio")
}

pub fn load_recent_files() -> Vec<RecentFileEntry> {
    let path = app_data_dir().join("recent.json");
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut entries: Vec<RecentFileEntry> = serde_json::from_str(&raw).unwrap_or_default();
    entries.retain(|e| Path::new(&e.path).exists());
    entries.truncate(MAX_RECENT_FILES);
    entries
}

pub fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
}

pub fn build_http_client(timeout_secs: u64) -> reqwest::blocking::Client {
    let mut builder = reqwest::blocking::Client::builder()
        .user_agent("RacePulseGpxStudio/1.0 (Native Rust Desktop; https://racepulse.ph)")
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .connect_timeout(std::time::Duration::from_secs(6));

    if let Ok(cert_path) = std::env::var("SSL_CERT_FILE") {
        if let Ok(pem_bytes) = fs::read(&cert_path) {
            if let Ok(certs) = reqwest::Certificate::from_pem_bundle(&pem_bytes) {
                for cert in certs {
                    builder = builder.add_root_certificate(cert);
                }
            } else if let Ok(cert) = reqwest::Certificate::from_pem(&pem_bytes) {
                builder = builder.add_root_certificate(cert);
            }
        }
    }

    builder
        .build()
        .expect("Failed constructing native Rust HTTP client")
}

pub fn record_recent_file(path: &Path, kind: &str) -> Vec<RecentFileEntry> {
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let path_str = clean_display_path(&canonical);
    let name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("route")
        .to_string();

    let mut entries = load_recent_files();
    entries.retain(|e| !e.path.eq_ignore_ascii_case(&path_str));
    entries.insert(
        0,
        RecentFileEntry {
            path: path_str,
            name,
            kind: kind.to_string(),
            opened_at_ms: now_unix_ms(),
        },
    );
    entries.truncate(MAX_RECENT_FILES);

    let store_path = app_data_dir().join("recent.json");
    if let Ok(json) = serde_json::to_string_pretty(&entries) {
        let _ = atomic_write_utf8(&store_path, &json);
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_gpx_with_waypoints_and_types() {
        let pts = vec![
            RoutePoint::new(16.4023, 120.5960, Some(1452.5)),
            RoutePoint::new(16.4123, 120.6060, Some(1510.0)),
        ];
        let cps = vec![Checkpoint {
            id: "cp-1".to_string(),
            name: "Aid & Water <1>".to_string(),
            kind: CheckpointKind::Water,
            lat: 16.4073,
            lon: 120.6010,
            ele: Some(1480.0),
            route_km: Some(0.8),
            pass_number: Some(1),
            notes: "Refill cups & ice".to_string(),
        }];
        let xml = export_gpx("Baguio 21K", "Pine ridge loop", &pts, &cps).unwrap();
        let parsed = parse_gpx(&xml).unwrap();
        assert_eq!(parsed.route_name, "Baguio 21K");
        assert_eq!(parsed.description, "Pine ridge loop");
        assert_eq!(parsed.points.len(), 2);
        assert_eq!(parsed.checkpoints.len(), 1);
        assert_eq!(parsed.checkpoints[0].name, "Aid & Water <1>");
        assert_eq!(parsed.checkpoints[0].kind, CheckpointKind::Water);
        assert_eq!(parsed.checkpoints[0].notes, "Refill cups & ice");
    }

    #[test]
    fn round_trips_overlapping_route_pass_numbers_in_gpx_and_project() {
        let half = vec![
            RoutePoint::new(8.1500, 125.1250, Some(620.0)),
            RoutePoint::new(8.1530, 125.1250, Some(635.0)),
            RoutePoint::new(8.1560, 125.1250, Some(650.0)),
        ];
        let pts = crate::geo::make_out_and_back(&half);
        let cps = vec![
            Checkpoint {
                id: "cp-out".to_string(),
                name: "CP Outbound".to_string(),
                kind: CheckpointKind::Checkpoint,
                lat: 8.1530,
                lon: 125.1250,
                ele: Some(635.0),
                route_km: Some(0.33),
                pass_number: Some(1),
                notes: String::new(),
            },
            Checkpoint {
                id: "cp-ret".to_string(),
                name: "CP Return".to_string(),
                kind: CheckpointKind::Checkpoint,
                lat: 8.1530,
                lon: 125.1250,
                ele: Some(635.0),
                route_km: Some(1.00),
                pass_number: Some(2),
                notes: String::new(),
            },
        ];
        let xml = export_gpx("Malaybalay Out-Back", "", &pts, &cps).unwrap();
        assert!(xml.contains("Pass 2"), "Exported GPX must include Pass 2 metadata in <cmt>");
        let parsed = parse_gpx(&xml).unwrap();
        assert_eq!(parsed.checkpoints.len(), 2);
        assert_eq!(parsed.checkpoints[0].pass_number, Some(1));
        assert_eq!(parsed.checkpoints[1].pass_number, Some(2));
        assert!(
            parsed.checkpoints[1].route_km.unwrap_or(0.0)
                > parsed.checkpoints[0].route_km.unwrap_or(0.0) + 0.4,
            "Return checkpoint must stay on Pass 2 distance after GPX round-trip"
        );
    }

    #[test]
    fn blocks_xxe_doctype_and_bad_coords() {
        let xxe = r#"<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY x SYSTEM "file:///etc/passwd">]><gpx><trk><trkseg><trkpt lat="16.4" lon="120.5"/></trkseg></trk></gpx>"#;
        assert!(parse_gpx(xxe).is_err());

        let bad_coord = r#"<gpx><trk><trkseg><trkpt lat="999" lon="120.5"/></trkseg></trk></gpx>"#;
        assert!(parse_gpx(bad_coord).is_err());
    }

    #[test]
    fn atomic_write_overwrites_safely() {
        let dir = std::env::temp_dir().join(format!("rp-gpx-native-test-{}", now_unix_ms()));
        let file = dir.join("course.gpx");
        atomic_write_utf8(&file, "<gpx>first</gpx>").unwrap();
        atomic_write_utf8(&file, "<gpx>second</gpx>").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "<gpx>second</gpx>");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitizes_filenames_for_windows() {
        assert_eq!(
            sanitize_suggested_filename("Baguio 21K: Pine/Loop?", "gpx"),
            "Baguio-21K--Pine-Loop.gpx"
        );
        assert_eq!(sanitize_suggested_filename("   ", ".rpgpx"), "racepulse-route.rpgpx");
    }
}
