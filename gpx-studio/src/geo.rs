use crate::model::{Checkpoint, CheckpointKind, RoutePoint, RouteStats};
use std::f64::consts::PI;

pub const TILE_SIZE: f64 = 256.0;
const EARTH_RADIUS_M: f64 = 6_371_008.8;
const MAX_MERCATOR_LAT: f64 = 85.051_128_78;

pub fn clamp_lat(lat: f64) -> f64 {
    lat.clamp(-MAX_MERCATOR_LAT, MAX_MERCATOR_LAT)
}

pub fn wrap_lon(lon: f64) -> f64 {
    let mut v = (lon + 180.0).rem_euclid(360.0) - 180.0;
    if v == -180.0 && lon > 0.0 {
        v = 180.0;
    }
    v
}

pub fn lat_lon_to_world_px(lat: f64, lon: f64, zoom: f64) -> (f64, f64) {
    let scale = TILE_SIZE * 2.0_f64.powf(zoom);
    let x = (lon + 180.0) / 360.0 * scale;
    let lat_rad = clamp_lat(lat).to_radians();
    let merc = ((PI / 4.0) + (lat_rad / 2.0)).tan().ln();
    let y = (1.0 - merc / PI) / 2.0 * scale;
    (x, y)
}

pub fn world_px_to_lat_lon(wx: f64, wy: f64, zoom: f64) -> (f64, f64) {
    let scale = TILE_SIZE * 2.0_f64.powf(zoom);
    let lon = wrap_lon((wx / scale) * 360.0 - 180.0);
    let n = PI - (2.0 * PI * wy) / scale;
    let lat = n.sinh().atan().to_degrees();
    (clamp_lat(lat), lon)
}

pub fn meters_per_pixel(lat: f64, zoom: f64) -> f64 {
    let cos_lat = clamp_lat(lat).to_radians().cos().max(0.05);
    (156_543.033_92 * cos_lat) / 2.0_f64.powf(zoom)
}

pub fn haversine_meters(a_lat: f64, a_lon: f64, b_lat: f64, b_lon: f64) -> f64 {
    let d_lat = (b_lat - a_lat).to_radians();
    let d_lon = (b_lon - a_lon).to_radians();
    let lat1 = a_lat.to_radians();
    let lat2 = b_lat.to_radians();
    let sin_dlat = (d_lat / 2.0).sin();
    let sin_dlon = (d_lon / 2.0).sin();
    let h = sin_dlat * sin_dlat + lat1.cos() * lat2.cos() * sin_dlon * sin_dlon;
    2.0 * EARTH_RADIUS_M * h.clamp(0.0, 1.0).sqrt().asin()
}

pub fn cumulative_distances_m(points: &[RoutePoint]) -> Vec<f64> {
    let mut out = Vec::with_capacity(points.len());
    if points.is_empty() {
        return out;
    }
    let mut total = 0.0;
    out.push(0.0);
    for i in 1..points.len() {
        let prev = &points[i - 1];
        let curr = &points[i];
        total += haversine_meters(prev.lat, prev.lon, curr.lat, curr.lon);
        out.push(total);
    }
    out
}

pub fn compute_route_stats(points: &[RoutePoint]) -> RouteStats {
    let mut stats = RouteStats {
        point_count: points.len(),
        ..Default::default()
    };
    if points.is_empty() {
        return stats;
    }

    let mut total_m = 0.0;
    let mut gain_m = 0.0;
    let mut loss_m = 0.0;
    let mut min_ele = f64::INFINITY;
    let mut max_ele = f64::NEG_INFINITY;
    let mut max_grade_pct = 0.0_f64;
    let mut has_ele = false;
    let mut anchor_ele: Option<f64> = None;

    for (idx, pt) in points.iter().enumerate() {
        if let Some(ele) = pt.ele.filter(|e| e.is_finite()) {
            has_ele = true;
            min_ele = min_ele.min(ele);
            max_ele = max_ele.max(ele);

            if let Some(prev_anchor) = anchor_ele {
                let diff = ele - prev_anchor;
                if diff.abs() >= 1.5 {
                    if diff > 0.0 {
                        gain_m += diff;
                    } else {
                        loss_m += -diff;
                    }
                    anchor_ele = Some(ele);
                }
            } else {
                anchor_ele = Some(ele);
            }
        }

        if idx > 0 {
            let prev = &points[idx - 1];
            let seg_m = haversine_meters(prev.lat, prev.lon, pt.lat, pt.lon);
            total_m += seg_m;

            if seg_m >= 5.0 {
                if let (Some(e0), Some(e1)) = (prev.ele, pt.ele) {
                    if e0.is_finite() && e1.is_finite() {
                        let grade = ((e1 - e0) / seg_m).abs() * 100.0;
                        if grade <= 65.0 {
                            max_grade_pct = max_grade_pct.max(grade);
                        }
                    }
                }
            }
        }
    }

    stats.total_km = total_m / 1000.0;
    stats.elevation_gain_m = gain_m;
    stats.elevation_loss_m = loss_m;
    stats.has_elevation = has_ele;
    if has_ele {
        stats.min_ele_m = Some(min_ele);
        stats.max_ele_m = Some(max_ele);
    }
    stats.max_grade_pct = max_grade_pct;
    stats
}

#[derive(Debug, Clone)]
pub struct RouteHit {
    pub segment_index: usize,
    pub lat: f64,
    pub lon: f64,
    pub ele: Option<f64>,
    pub route_km: f64,
    pub distance_px: f32,
    pub pass_number: u32,
    pub pass_label: String,
    pub dir_x: f32,
    pub dir_y: f32,
}

#[derive(Debug, Clone)]
pub struct RouteSnapCandidate {
    #[allow(dead_code)]
    pub segment_index: usize,
    pub lat: f64,
    pub lon: f64,
    pub ele: Option<f64>,
    pub route_km: f64,
    pub offset_m: f64,
    pub pass_number: u32,
    pub pass_label: String,
}

fn assign_pass_labels(dirs: &[(f64, f64)]) -> Vec<String> {
    let n = dirs.len();
    if n <= 1 {
        return vec!["Pass 1".to_string(); n];
    }

    let dot = |a: (f64, f64), b: (f64, f64)| a.0 * b.0 + a.1 * b.1;
    let d0 = dirs[0];

    if n == 2 {
        let dp = dot(d0, dirs[1]);
        if dp < -0.35 {
            return vec![
                "Pass 1 (Outbound)".to_string(),
                "Pass 2 (Return)".to_string(),
            ];
        }
        if dp > 0.35 {
            return vec![
                "Pass 1 (Lap 1)".to_string(),
                "Pass 2 (Lap 2)".to_string(),
            ];
        }
        return vec!["Pass 1".to_string(), "Pass 2".to_string()];
    }

    let all_same_dir = dirs.iter().skip(1).all(|&d| dot(d0, d) > 0.35);
    let has_opposing = dirs.iter().skip(1).any(|&d| dot(d0, d) < -0.35);
    dirs.iter()
        .enumerate()
        .map(|(idx, &d)| {
            let p = idx + 1;
            if all_same_dir {
                format!("Pass {p} (Lap {p})")
            } else if has_opposing {
                let dp = dot(d0, d);
                if idx == 0 || dp > 0.35 {
                    format!("Pass {p} (Outbound)")
                } else if dp < -0.35 {
                    format!("Pass {p} (Return)")
                } else {
                    format!("Pass {p}")
                }
            } else {
                format!("Pass {p}")
            }
        })
        .collect()
}

fn unit_screen_dir(screen_points: &[egui::Pos2], seg_idx: usize) -> (f32, f32) {
    let n = screen_points.len();
    if n < 2 || seg_idx >= n - 1 {
        return (1.0, 0.0);
    }
    let ab = screen_points[seg_idx + 1] - screen_points[seg_idx];
    let len = ab.length();
    if len > 1e-4 {
        return (ab.x / len, ab.y / len);
    }
    for radius in 1..=6usize {
        let a_i = seg_idx.saturating_sub(radius);
        let b_i = (seg_idx + 1 + radius).min(n - 1);
        let v = screen_points[b_i] - screen_points[a_i];
        let vlen = v.length();
        if vlen > 1e-4 {
            return (v.x / vlen, v.y / vlen);
        }
    }
    (1.0, 0.0)
}

fn unit_geo_dir(points: &[RoutePoint], seg_idx: usize, cos_lat: f64) -> (f64, f64) {
    let n = points.len();
    if n < 2 || seg_idx >= n - 1 {
        return (1.0, 0.0);
    }
    let dx = (points[seg_idx + 1].lon - points[seg_idx].lon) * cos_lat;
    let dy = points[seg_idx + 1].lat - points[seg_idx].lat;
    let len = (dx * dx + dy * dy).sqrt();
    if len > 1e-9 {
        return (dx / len, dy / len);
    }
    for radius in 1..=6usize {
        let a_i = seg_idx.saturating_sub(radius);
        let b_i = (seg_idx + 1 + radius).min(n - 1);
        let vx = (points[b_i].lon - points[a_i].lon) * cos_lat;
        let vy = points[b_i].lat - points[a_i].lat;
        let vlen = (vx * vx + vy * vy).sqrt();
        if vlen > 1e-9 {
            return (vx / vlen, vy / vlen);
        }
    }
    (1.0, 0.0)
}

pub fn project_screen_point_to_route_candidates(
    points: &[RoutePoint],
    screen_points: &[egui::Pos2],
    cum_dist_m: &[f64],
    cursor: egui::Pos2,
    max_distance_px: f32,
) -> Vec<RouteHit> {
    if points.len() < 2 || screen_points.len() != points.len() || cum_dist_m.len() != points.len() {
        return Vec::new();
    }

    let leave_px = (max_distance_px * 1.45).max(20.0);
    let mut runs: Vec<(RouteHit, (f64, f64))> = Vec::new();
    let mut active_best: Option<(RouteHit, (f64, f64))> = None;
    let mut active_dir: Option<(f64, f64)> = None;

    for i in 0..(points.len() - 1) {
        let a = screen_points[i];
        let b = screen_points[i + 1];
        let ab = b - a;
        let len_sq = ab.length_sq();
        let t = if len_sq > 1e-6 {
            ((cursor - a).dot(ab) / len_sq).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let proj = a + ab * t;
        let dist_px = cursor.distance(proj);

        if dist_px <= max_distance_px {
            let tf = t as f64;
            let pa = &points[i];
            let pb = &points[i + 1];
            let lat = pa.lat + (pb.lat - pa.lat) * tf;
            let lon = pa.lon + (pb.lon - pa.lon) * tf;
            let ele = match (pa.ele, pb.ele) {
                (Some(ea), Some(eb)) => Some(ea + (eb - ea) * tf),
                (Some(ea), None) => Some(ea),
                (None, Some(eb)) => Some(eb),
                (None, None) => None,
            };
            let seg_dist = cum_dist_m[i + 1] - cum_dist_m[i];
            let route_km = (cum_dist_m[i] + seg_dist * tf) / 1000.0;
            let (dir_x, dir_y) = unit_screen_dir(screen_points, i);
            let dir64 = (dir_x as f64, dir_y as f64);

            let candidate = RouteHit {
                segment_index: i,
                lat,
                lon,
                ele,
                route_km,
                distance_px: dist_px,
                pass_number: 1,
                pass_label: String::new(),
                dir_x,
                dir_y,
            };

            let reversed_inside_corridor = active_best
                .as_ref()
                .zip(active_dir)
                .map(|((best, _), prev_dir)| {
                    let dp = prev_dir.0 * dir64.0 + prev_dir.1 * dir64.1;
                    dp < -0.45 && (route_km - best.route_km).abs() >= 0.03
                })
                .unwrap_or(false);

            if reversed_inside_corridor {
                if let Some(prev) = active_best.take() {
                    runs.push(prev);
                }
                active_best = Some((candidate, dir64));
                active_dir = Some(dir64);
            } else if let Some((ref mut best, ref mut best_dir)) = active_best {
                if dist_px < best.distance_px {
                    *best = candidate;
                    *best_dir = dir64;
                }
            } else {
                active_best = Some((candidate, dir64));
                active_dir = Some(dir64);
            }
        } else if dist_px > leave_px {
            if let Some(prev) = active_best.take() {
                runs.push(prev);
            }
            active_dir = None;
        }
    }

    if let Some(last) = active_best.take() {
        runs.push(last);
    }

    if runs.is_empty() {
        return Vec::new();
    }

    // Deduplicate micro-reentries along the same direction within 25 m
    let mut deduped: Vec<(RouteHit, (f64, f64))> = Vec::with_capacity(runs.len());
    for (hit, dir) in runs {
        if let Some((prev_hit, prev_dir)) = deduped.last_mut() {
            let dp = prev_dir.0 * dir.0 + prev_dir.1 * dir.1;
            if (hit.route_km - prev_hit.route_km).abs() < 0.025 && dp >= -0.35 {
                if hit.distance_px < prev_hit.distance_px {
                    *prev_hit = hit;
                    *prev_dir = dir;
                }
                continue;
            }
        }
        deduped.push((hit, dir));
    }

    deduped.sort_by(|a, b| a.0.route_km.total_cmp(&b.0.route_km));
    let dirs: Vec<(f64, f64)> = deduped.iter().map(|(_, d)| *d).collect();
    let labels = assign_pass_labels(&dirs);

    deduped
        .into_iter()
        .enumerate()
        .map(|(idx, (mut hit, _))| {
            hit.pass_number = (idx + 1) as u32;
            hit.pass_label = labels[idx].clone();
            hit
        })
        .collect()
}

#[allow(dead_code)]
pub fn project_screen_point_to_route(
    points: &[RoutePoint],
    screen_points: &[egui::Pos2],
    cum_dist_m: &[f64],
    cursor: egui::Pos2,
    max_distance_px: f32,
) -> Option<RouteHit> {
    let candidates =
        project_screen_point_to_route_candidates(points, screen_points, cum_dist_m, cursor, max_distance_px);
    candidates
        .into_iter()
        .min_by(|a, b| a.distance_px.total_cmp(&b.distance_px))
}

pub fn snap_lat_lon_to_route_candidates(
    points: &[RoutePoint],
    lat: f64,
    lon: f64,
    max_offset_m: f64,
) -> Vec<RouteSnapCandidate> {
    if points.is_empty() {
        return Vec::new();
    }
    if points.len() == 1 {
        let d = haversine_meters(lat, lon, points[0].lat, points[0].lon);
        if d <= max_offset_m {
            return vec![RouteSnapCandidate {
                segment_index: 0,
                lat: points[0].lat,
                lon: points[0].lon,
                ele: points[0].ele,
                route_km: 0.0,
                offset_m: d,
                pass_number: 1,
                pass_label: "Pass 1".to_string(),
            }];
        }
        return Vec::new();
    }

    let cum = cumulative_distances_m(points);
    let cos_lat = clamp_lat(lat).to_radians().cos().max(0.1);
    let mut seg_matches: Vec<(usize, f64, f64, f64, Option<f64>, f64)> =
        Vec::with_capacity(points.len().saturating_sub(1));
    let mut min_dist = f64::INFINITY;

    for i in 0..(points.len() - 1) {
        let a = &points[i];
        let b = &points[i + 1];
        let ax = a.lon * cos_lat;
        let ay = a.lat;
        let bx = b.lon * cos_lat;
        let by = b.lat;
        let px = lon * cos_lat;
        let py = lat;

        let dx = bx - ax;
        let dy = by - ay;
        let len_sq = dx * dx + dy * dy;
        let t = if len_sq > 1e-14 {
            (((px - ax) * dx + (py - ay) * dy) / len_sq).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let proj_lat = a.lat + (b.lat - a.lat) * t;
        let proj_lon = a.lon + (b.lon - a.lon) * t;
        let dist_m = haversine_meters(lat, lon, proj_lat, proj_lon);
        if dist_m < min_dist {
            min_dist = dist_m;
        }
        let ele = match (a.ele, b.ele) {
            (Some(ea), Some(eb)) => Some(ea + (eb - ea) * t),
            (Some(ea), None) => Some(ea),
            (None, Some(eb)) => Some(eb),
            (None, None) => None,
        };
        let route_km = (cum[i] + (cum[i + 1] - cum[i]) * t) / 1000.0;
        seg_matches.push((i, proj_lat, proj_lon, route_km, ele, dist_m));
    }

    if min_dist > max_offset_m {
        return Vec::new();
    }

    let corridor_m = (min_dist + 25.0).max(35.0).min(max_offset_m);
    let leave_m = (corridor_m * 1.5).max(55.0);

    let mut runs: Vec<(RouteSnapCandidate, (f64, f64))> = Vec::new();
    let mut active_best: Option<(RouteSnapCandidate, (f64, f64))> = None;
    let mut active_dir: Option<(f64, f64)> = None;

    for (i, proj_lat, proj_lon, route_km, ele, dist_m) in seg_matches {
        if dist_m <= corridor_m {
            let dir = unit_geo_dir(points, i, cos_lat);
            let cand = RouteSnapCandidate {
                segment_index: i,
                lat: proj_lat,
                lon: proj_lon,
                ele,
                route_km,
                offset_m: dist_m,
                pass_number: 1,
                pass_label: String::new(),
            };
            let reversed_inside = active_best
                .as_ref()
                .zip(active_dir)
                .map(|((best, _), prev_dir)| {
                    let dp = prev_dir.0 * dir.0 + prev_dir.1 * dir.1;
                    dp < -0.45 && (route_km - best.route_km).abs() >= 0.03
                })
                .unwrap_or(false);

            if reversed_inside {
                if let Some(prev) = active_best.take() {
                    runs.push(prev);
                }
                active_best = Some((cand, dir));
                active_dir = Some(dir);
            } else if let Some((ref mut best, ref mut best_dir)) = active_best {
                if dist_m < best.offset_m {
                    *best = cand;
                    *best_dir = dir;
                }
            } else {
                active_best = Some((cand, dir));
                active_dir = Some(dir);
            }
        } else if dist_m > leave_m {
            if let Some(prev) = active_best.take() {
                runs.push(prev);
            }
            active_dir = None;
        }
    }

    if let Some(last) = active_best.take() {
        runs.push(last);
    }

    let mut deduped: Vec<(RouteSnapCandidate, (f64, f64))> = Vec::with_capacity(runs.len());
    for (cand, dir) in runs {
        if let Some((prev_cand, prev_dir)) = deduped.last_mut() {
            let dp = prev_dir.0 * dir.0 + prev_dir.1 * dir.1;
            if (cand.route_km - prev_cand.route_km).abs() < 0.03 && dp >= -0.35 {
                if cand.offset_m < prev_cand.offset_m {
                    *prev_cand = cand;
                    *prev_dir = dir;
                }
                continue;
            }
        }
        deduped.push((cand, dir));
    }

    deduped.sort_by(|a, b| a.0.route_km.total_cmp(&b.0.route_km));
    let dirs: Vec<(f64, f64)> = deduped.iter().map(|(_, d)| *d).collect();
    let labels = assign_pass_labels(&dirs);

    deduped
        .into_iter()
        .enumerate()
        .map(|(idx, (mut cand, _))| {
            cand.pass_number = (idx + 1) as u32;
            cand.pass_label = labels[idx].clone();
            cand
        })
        .collect()
}

#[allow(dead_code)]
pub fn snap_lat_lon_to_route(
    points: &[RoutePoint],
    lat: f64,
    lon: f64,
) -> Option<(f64, f64, f64, Option<f64>, f64)> {
    let candidates = snap_lat_lon_to_route_candidates(points, lat, lon, f64::INFINITY);
    candidates
        .into_iter()
        .min_by(|a, b| a.offset_m.total_cmp(&b.offset_m))
        .map(|c| (c.lat, c.lon, c.route_km, c.ele, c.offset_m))
}

pub fn recalculate_checkpoint_km(points: &[RoutePoint], checkpoints: &mut [Checkpoint]) {
    for cp in checkpoints.iter_mut() {
        let candidates = snap_lat_lon_to_route_candidates(points, cp.lat, cp.lon, 250.0);
        if candidates.is_empty() {
            cp.route_km = None;
            cp.pass_number = None;
            continue;
        }
        let chosen = if let Some(preferred_pass) = cp.pass_number {
            candidates
                .iter()
                .find(|c| c.pass_number == preferred_pass)
                .or_else(|| {
                    cp.route_km.and_then(|prev_km| {
                        candidates
                            .iter()
                            .min_by(|a, b| (a.route_km - prev_km).abs().total_cmp(&(b.route_km - prev_km).abs()))
                    })
                })
                .or_else(|| candidates.iter().min_by(|a, b| a.offset_m.total_cmp(&b.offset_m)))
        } else if let Some(prev_km) = cp.route_km {
            if candidates.len() > 1 {
                candidates
                    .iter()
                    .min_by(|a, b| (a.route_km - prev_km).abs().total_cmp(&(b.route_km - prev_km).abs()))
            } else {
                candidates.first()
            }
        } else {
            candidates.iter().min_by(|a, b| a.offset_m.total_cmp(&b.offset_m))
        };

        if let Some(c) = chosen {
            cp.route_km = Some(c.route_km);
            cp.pass_number = Some(c.pass_number);
            if cp.ele.is_none() {
                cp.ele = c.ele;
            }
        }
    }
}

pub fn point_at_distance_m(points: &[RoutePoint], cum_dist_m: &[f64], target_m: f64) -> Option<(RoutePoint, f64)> {
    if points.is_empty() || cum_dist_m.len() != points.len() {
        return None;
    }
    if points.len() == 1 || target_m <= 0.0 {
        return Some((points[0].clone(), 0.0));
    }
    let total = *cum_dist_m.last().unwrap_or(&0.0);
    if target_m >= total {
        return Some((points.last()?.clone(), 0.0));
    }

    let idx = cum_dist_m
        .partition_point(|&d| d < target_m)
        .saturating_sub(1)
        .min(points.len() - 2);
    let d0 = cum_dist_m[idx];
    let d1 = cum_dist_m[idx + 1];
    let span = (d1 - d0).max(1e-6);
    let t = ((target_m - d0) / span).clamp(0.0, 1.0);
    let a = &points[idx];
    let b = &points[idx + 1];
    let ele = match (a.ele, b.ele) {
        (Some(ea), Some(eb)) => Some(ea + (eb - ea) * t),
        (Some(ea), None) => Some(ea),
        (None, Some(eb)) => Some(eb),
        (None, None) => None,
    };
    let grade_pct = match (a.ele, b.ele) {
        (Some(ea), Some(eb)) if span >= 2.0 => ((eb - ea) / span) * 100.0,
        _ => 0.0,
    };
    Some((
        RoutePoint::new(
            a.lat + (b.lat - a.lat) * t,
            a.lon + (b.lon - a.lon) * t,
            ele,
        ),
        grade_pct,
    ))
}

/// Erases vertices within `radius_m` of `(center_lat, center_lon)`.
/// Subdivides long segments intersecting the brush first so erasing a sparse 2-3 point line works
/// smoothly without ever crashing when 0..=2 points remain.
pub fn erase_points_in_radius(
    points: &[RoutePoint],
    center_lat: f64,
    center_lon: f64,
    radius_m: f64,
) -> (Vec<RoutePoint>, usize) {
    if points.is_empty() {
        return (Vec::new(), 0);
    }

    let safe_radius = radius_m.max(5.0);
    let mut dense: Vec<RoutePoint> = Vec::with_capacity(points.len() + 8);
    dense.push(points[0].clone());

    for i in 0..points.len().saturating_sub(1) {
        let a = &points[i];
        let b = &points[i + 1];
        let seg_m = haversine_meters(a.lat, a.lon, b.lat, b.lon);
        let step_m = (safe_radius * 0.65).max(10.0);
        if seg_m > step_m * 1.5 {
            // Check midpoint proximity quickly before subdividing
            let mid_lat = (a.lat + b.lat) * 0.5;
            let mid_lon = (a.lon + b.lon) * 0.5;
            let dist_mid = haversine_meters(center_lat, center_lon, mid_lat, mid_lon);
            if dist_mid <= seg_m * 0.6 + safe_radius * 1.5 {
                let steps = ((seg_m / step_m).ceil() as usize).clamp(2, 64);
                for s in 1..steps {
                    let t = (s as f64) / (steps as f64);
                    let ele = match (a.ele, b.ele) {
                        (Some(ea), Some(eb)) => Some(ea + (eb - ea) * t),
                        (Some(ea), None) => Some(ea),
                        (None, Some(eb)) => Some(eb),
                        (None, None) => None,
                    };
                    dense.push(RoutePoint::new(
                        a.lat + (b.lat - a.lat) * t,
                        a.lon + (b.lon - a.lon) * t,
                        ele,
                    ));
                }
            }
        }
        dense.push(b.clone());
    }

    let mut remaining = Vec::with_capacity(dense.len());
    let mut removed = 0usize;
    for pt in dense {
        if haversine_meters(center_lat, center_lon, pt.lat, pt.lon) <= safe_radius {
            removed += 1;
        } else {
            remaining.push(pt);
        }
    }

    if remaining.len() == 1 && removed > 0 {
        remaining.clear();
    }

    (remaining, removed)
}

pub fn chaikin_smooth(points: &[RoutePoint], iterations: usize) -> Vec<RoutePoint> {
    if points.len() < 3 || iterations == 0 {
        return points.to_vec();
    }
    let mut current = points.to_vec();
    for _ in 0..iterations.min(4) {
        if current.len() < 3 {
            break;
        }
        let mut next = Vec::with_capacity(current.len() * 2);
        next.push(current[0].clone());
        for i in 0..(current.len() - 1) {
            let p0 = &current[i];
            let p1 = &current[i + 1];
            let q = interpolate_point(p0, p1, 0.25);
            let r = interpolate_point(p0, p1, 0.75);
            next.push(q);
            next.push(r);
        }
        next.push(current[current.len() - 1].clone());
        current = next;
    }
    current
}

fn interpolate_point(a: &RoutePoint, b: &RoutePoint, t: f64) -> RoutePoint {
    let ele = match (a.ele, b.ele) {
        (Some(ea), Some(eb)) => Some(ea + (eb - ea) * t),
        (Some(ea), None) => Some(ea),
        (None, Some(eb)) => Some(eb),
        (None, None) => None,
    };
    RoutePoint::new(
        a.lat + (b.lat - a.lat) * t,
        a.lon + (b.lon - a.lon) * t,
        ele,
    )
}

pub fn make_out_and_back(points: &[RoutePoint]) -> Vec<RoutePoint> {
    if points.len() < 2 {
        return points.to_vec();
    }
    let mut out = points.to_vec();
    for pt in points.iter().rev().skip(1) {
        out.push(pt.clone());
    }
    out
}

pub fn close_loop(points: &[RoutePoint]) -> Vec<RoutePoint> {
    if points.len() < 3 {
        return points.to_vec();
    }
    let first = &points[0];
    let last = &points[points.len() - 1];
    if haversine_meters(first.lat, first.lon, last.lat, last.lon) < 5.0 {
        return points.to_vec();
    }
    let mut out = points.to_vec();
    out.push(first.clone());
    out
}

pub fn reverse_route(points: &mut [RoutePoint]) {
    points.reverse();
}

pub fn generate_split_checkpoints(
    points: &[RoutePoint],
    interval_km: f64,
    existing: &[Checkpoint],
) -> Vec<Checkpoint> {
    let mut out: Vec<Checkpoint> = existing
        .iter()
        .filter(|cp| cp.kind != CheckpointKind::SplitKm)
        .cloned()
        .collect();

    if points.len() < 2 || interval_km <= 0.1 {
        return out;
    }

    let cum = cumulative_distances_m(points);
    let total_m = *cum.last().unwrap_or(&0.0);
    let step_m = interval_km * 1000.0;
    let mut target_m = step_m;
    let mut idx = 1usize;

    while target_m + 50.0 < total_m && idx <= 500 {
        if let Some((pt, _)) = point_at_distance_m(points, &cum, target_m) {
            let km_val = target_m / 1000.0;
            let name = if (km_val - km_val.round()).abs() < 0.01 {
                format!("KM {}", km_val.round() as i32)
            } else {
                format!("KM {km_val:.1}")
            };
            let pass_number = snap_lat_lon_to_route_candidates(points, pt.lat, pt.lon, 60.0)
                .into_iter()
                .min_by(|a, b| (a.route_km - km_val).abs().total_cmp(&(b.route_km - km_val).abs()))
                .map(|c| c.pass_number);
            out.push(Checkpoint {
                id: format!("split-{idx}-{}", (km_val * 100.0).round() as i64),
                name,
                kind: CheckpointKind::SplitKm,
                lat: pt.lat,
                lon: pt.lon,
                ele: pt.ele,
                route_km: Some(km_val),
                pass_number,
                notes: format!("Auto-generated {interval_km:.1} km split"),
            });
        }
        target_m += step_m;
        idx += 1;
    }

    out
}

pub fn route_bounds(points: &[RoutePoint]) -> Option<(f64, f64, f64, f64)> {
    if points.is_empty() {
        return None;
    }
    let mut min_lat = f64::INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    let mut min_lon = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    for pt in points {
        min_lat = min_lat.min(pt.lat);
        max_lat = max_lat.max(pt.lat);
        min_lon = min_lon.min(pt.lon);
        max_lon = max_lon.max(pt.lon);
    }
    Some((min_lat, max_lat, min_lon, max_lon))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mercator_round_trips_philippine_coordinates() {
        let lat = 16.4023;
        let lon = 120.5960;
        let zoom = 14.5;
        let (wx, wy) = lat_lon_to_world_px(lat, lon, zoom);
        let (rlat, rlon) = world_px_to_lat_lon(wx, wy, zoom);
        assert!((lat - rlat).abs() < 1e-6);
        assert!((lon - rlon).abs() < 1e-6);
    }

    #[test]
    fn haversine_and_stats_compute_distance_and_elevation() {
        let pts = vec![
            RoutePoint::new(16.4000, 120.5900, Some(1450.0)),
            RoutePoint::new(16.4090, 120.5900, Some(1490.0)),
            RoutePoint::new(16.4180, 120.5900, Some(1470.0)),
        ];
        let stats = compute_route_stats(&pts);
        assert!(stats.total_km > 1.9 && stats.total_km < 2.1);
        assert!((stats.elevation_gain_m - 40.0).abs() < 0.1);
        assert!((stats.elevation_loss_m - 20.0).abs() < 0.1);
        assert!(stats.has_elevation);
        assert_eq!(stats.min_ele_m, Some(1450.0));
        assert_eq!(stats.max_ele_m, Some(1490.0));
    }

    #[test]
    fn forgiving_eraser_subdivides_and_clears_without_panicking() {
        let pts = vec![
            RoutePoint::new(16.4000, 120.5900, Some(1450.0)),
            RoutePoint::new(16.4050, 120.5900, Some(1460.0)),
            RoutePoint::new(16.4100, 120.5900, Some(1470.0)),
        ];
        let (after_mid, removed) = erase_points_in_radius(&pts, 16.4050, 120.5900, 60.0);
        assert!(removed > 0);
        assert!(after_mid.len() >= 2);

        let tiny = vec![
            RoutePoint::new(16.4000, 120.5900, None),
            RoutePoint::new(16.4002, 120.5900, None),
        ];
        let (cleared, rem_tiny) = erase_points_in_radius(&tiny, 16.4001, 120.5900, 100.0);
        assert!(rem_tiny >= 1);
        assert!(cleared.is_empty());
    }

    #[test]
    fn chaikin_out_and_back_close_loop_and_splits_work() {
        let pts = vec![
            RoutePoint::new(16.4000, 120.5900, Some(1400.0)),
            RoutePoint::new(16.4100, 120.5900, Some(1450.0)),
            RoutePoint::new(16.4100, 120.6000, Some(1480.0)),
        ];
        let smooth = chaikin_smooth(&pts, 1);
        assert!(smooth.len() > pts.len());
        assert_eq!(smooth.first(), pts.first());
        assert_eq!(smooth.last(), pts.last());

        let ob = make_out_and_back(&pts);
        assert_eq!(ob.len(), 5);
        assert_eq!(ob.first(), ob.last());

        let looped = close_loop(&pts);
        assert_eq!(looped.len(), 4);
        assert_eq!(looped.first(), looped.last());

        let user_cp = Checkpoint {
            id: "u1".to_string(),
            name: "Water 1".to_string(),
            kind: CheckpointKind::Water,
            lat: 16.4050,
            lon: 120.5900,
            ele: Some(1425.0),
            route_km: Some(0.55),
            pass_number: Some(1),
            notes: String::new(),
        };
        let with_splits = generate_split_checkpoints(&pts, 1.0, &[user_cp]);
        assert!(with_splits.iter().any(|c| c.name == "Water 1"));
        assert!(with_splits.iter().any(|c| c.name == "KM 1"));
    }

    #[test]
    fn colliding_out_and_back_route_exposes_selectable_outbound_and_return_passes() {
        let half = vec![
            RoutePoint::new(8.1500, 125.1250, Some(620.0)),
            RoutePoint::new(8.1520, 125.1250, Some(630.0)),
            RoutePoint::new(8.1540, 125.1250, Some(640.0)),
            RoutePoint::new(8.1563, 125.1250, Some(650.0)),
        ];
        let ob = make_out_and_back(&half);
        let cum = cumulative_distances_m(&ob);
        let zoom = 15.0;
        let screen_pts: Vec<egui::Pos2> = ob
            .iter()
            .map(|pt| {
                let (wx, wy) = lat_lon_to_world_px(pt.lat, pt.lon, zoom);
                egui::Pos2::new(wx as f32, wy as f32)
            })
            .collect();

        // Click on the shared outbound/return road at 8.1520
        let click_mid = screen_pts[1];
        let hits = project_screen_point_to_route_candidates(&ob, &screen_pts, &cum, click_mid, 24.0);
        assert_eq!(hits.len(), 2, "Expected outbound and return candidates on overlapping road");
        assert_eq!(hits[0].pass_number, 1);
        assert_eq!(hits[1].pass_number, 2);
        assert!(hits[0].route_km < 0.30);
        assert!(hits[1].route_km > 1.10);
        assert!(hits[0].pass_label.to_ascii_lowercase().contains("outbound"));
        assert!(hits[1].pass_label.to_ascii_lowercase().contains("return"));

        // Click right at the Start/Finish overlap
        let click_start = screen_pts[0];
        let start_hits =
            project_screen_point_to_route_candidates(&ob, &screen_pts, &cum, click_start, 24.0);
        assert_eq!(start_hits.len(), 2, "Expected both start and finish passes at overlapping start/finish");
        assert!(start_hits[0].route_km < 0.05);
        assert!(start_hits[1].route_km > 1.35);

        // Recalculate must preserve a Pass 2 checkpoint instead of snapping it back to Pass 1
        let mut cps = vec![Checkpoint {
            id: "cp-ret".to_string(),
            name: "Return Checkpoint".to_string(),
            kind: CheckpointKind::Checkpoint,
            lat: hits[1].lat,
            lon: hits[1].lon,
            ele: hits[1].ele,
            route_km: Some(hits[1].route_km),
            pass_number: Some(2),
            notes: String::new(),
        }];
        recalculate_checkpoint_km(&ob, &mut cps);
        assert_eq!(cps[0].pass_number, Some(2));
        assert!(cps[0].route_km.unwrap_or(0.0) > 1.10);
    }

    #[test]
    fn non_overlapping_route_produces_single_candidate() {
        let curve = vec![
            RoutePoint::new(8.1500, 125.1250, None),
            RoutePoint::new(8.1515, 125.1255, None),
            RoutePoint::new(8.1530, 125.1270, None),
            RoutePoint::new(8.1545, 125.1290, None),
        ];
        let cum = cumulative_distances_m(&curve);
        let screen_pts: Vec<egui::Pos2> = curve
            .iter()
            .map(|pt| {
                let (wx, wy) = lat_lon_to_world_px(pt.lat, pt.lon, 15.0);
                egui::Pos2::new(wx as f32, wy as f32)
            })
            .collect();
        let hits = project_screen_point_to_route_candidates(&curve, &screen_pts, &cum, screen_pts[1], 24.0);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].pass_number, 1);
    }
}
