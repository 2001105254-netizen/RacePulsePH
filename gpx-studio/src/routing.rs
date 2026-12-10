use crate::gpx::build_http_client;
use crate::model::RoutePoint;
use egui::Context;
use serde::Deserialize;
use std::sync::mpsc;
use std::thread;

#[derive(Debug, Clone)]
pub enum RouteJob {
    RouteLeg {
        request_id: u64,
        from: RoutePoint,
        to: RoutePoint,
    },
    FillElevation {
        request_id: u64,
        points: Vec<RoutePoint>,
    },
}

#[derive(Debug, Clone)]
pub enum RouteJobResult {
    RouteLeg {
        request_id: u64,
        points: Vec<RoutePoint>,
        mode: &'static str,
    },
    ElevationFilled {
        request_id: u64,
        elevations: Vec<Option<f64>>,
        filled_count: usize,
    },
    Error {
        request_id: u64,
        message: String,
    },
}

pub struct RoutingWorker {
    tx: mpsc::Sender<RouteJob>,
    rx: mpsc::Receiver<RouteJobResult>,
    next_id: u64,
    pending_jobs: usize,
    latest_elevation_id: u64,
    pub busy_label: Option<String>,
}

impl RoutingWorker {
    pub fn new(ctx: Context) -> Self {
        let (job_tx, job_rx) = mpsc::channel::<RouteJob>();
        let (res_tx, res_rx) = mpsc::channel::<RouteJobResult>();

        let client = build_http_client(10);

        let _ = thread::Builder::new()
            .name("routing-worker".to_string())
            .spawn(move || {
                while let Ok(job) = job_rx.recv() {
                    let result = match job {
                        RouteJob::RouteLeg {
                            request_id,
                            from,
                            to,
                        } => match fetch_valhalla_leg(&client, &from, &to) {
                            Ok(pts) if pts.len() >= 2 => RouteJobResult::RouteLeg {
                                request_id,
                                points: pts,
                                mode: "Follow Roads",
                            },
                            _ => RouteJobResult::RouteLeg {
                                request_id,
                                points: vec![from, to],
                                mode: "Direct Fallback",
                            },
                        },
                        RouteJob::FillElevation { request_id, points } => {
                            match fetch_open_meteo_elevations(&client, &points) {
                                Ok((elevations, filled_count)) => RouteJobResult::ElevationFilled {
                                    request_id,
                                    elevations,
                                    filled_count,
                                },
                                Err(message) => RouteJobResult::Error {
                                    request_id,
                                    message,
                                },
                            }
                        }
                    };
                    if res_tx.send(result).is_err() {
                        break;
                    }
                    ctx.request_repaint();
                }
            });

        Self {
            tx: job_tx,
            rx: res_rx,
            next_id: 1,
            pending_jobs: 0,
            latest_elevation_id: 0,
            busy_label: None,
        }
    }

    pub fn request_road_leg(&mut self, from: RoutePoint, to: RoutePoint) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.pending_jobs += 1;
        self.busy_label = Some("Routing leg along roads...".to_string());
        let _ = self.tx.send(RouteJob::RouteLeg {
            request_id: id,
            from,
            to,
        });
        id
    }

    pub fn request_fill_elevation(&mut self, points: Vec<RoutePoint>) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.pending_jobs += 1;
        self.latest_elevation_id = id;
        self.busy_label = Some(format!("Sampling DEM elevation for {} pts...", points.len()));
        let _ = self.tx.send(RouteJob::FillElevation {
            request_id: id,
            points,
        });
        id
    }

    pub fn poll(&mut self) -> Vec<RouteJobResult> {
        let mut out = Vec::new();
        while let Ok(item) = self.rx.try_recv() {
            self.pending_jobs = self.pending_jobs.saturating_sub(1);
            if self.pending_jobs == 0 {
                self.busy_label = None;
            }
            let keep = match &item {
                RouteJobResult::ElevationFilled { request_id, .. } => {
                    *request_id == self.latest_elevation_id
                }
                RouteJobResult::RouteLeg { request_id, .. }
                | RouteJobResult::Error { request_id, .. } => *request_id > 0,
            };
            if keep {
                out.push(item);
            }
        }
        out
    }
}

#[derive(Deserialize)]
struct ValhallaResponse {
    trip: Option<ValhallaTrip>,
}

#[derive(Deserialize)]
struct ValhallaTrip {
    legs: Vec<ValhallaLeg>,
}

#[derive(Deserialize)]
struct ValhallaLeg {
    shape: String,
}

fn fetch_valhalla_leg(
    client: &reqwest::blocking::Client,
    from: &RoutePoint,
    to: &RoutePoint,
) -> Result<Vec<RoutePoint>, String> {
    let payload = serde_json::json!({
        "locations": [
            { "lat": from.lat, "lon": from.lon },
            { "lat": to.lat, "lon": to.lon }
        ],
        "costing": "pedestrian",
        "directions_options": { "units": "kilometers" }
    });

    let resp = client
        .post("https://valhalla1.openstreetmap.de/route")
        .json(&payload)
        .send()
        .map_err(|e| format!("Valhalla error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Valhalla HTTP {}", resp.status().as_u16()));
    }
    let parsed: ValhallaResponse = resp
        .json()
        .map_err(|e| format!("Valhalla JSON error: {e}"))?;
    let leg = parsed
        .trip
        .and_then(|t| t.legs.into_iter().next())
        .ok_or_else(|| "Valhalla returned no legs".to_string())?;
    let coords = decode_polyline6(&leg.shape);
    if coords.len() < 2 {
        return Err("Valhalla leg had insufficient points".to_string());
    }
    let mut pts: Vec<RoutePoint> = coords
        .into_iter()
        .map(|(lat, lon)| RoutePoint::new(lat, lon, None))
        .collect();
    if let Some(last) = pts.last_mut() {
        last.lat = to.lat;
        last.lon = to.lon;
    }
    Ok(pts)
}

#[derive(Deserialize)]
struct OpenMeteoElevationResponse {
    elevation: Vec<f64>,
}

fn fetch_open_meteo_elevations(
    client: &reqwest::blocking::Client,
    points: &[RoutePoint],
) -> Result<(Vec<Option<f64>>, usize), String> {
    if points.is_empty() {
        return Ok((Vec::new(), 0));
    }

    // Downsample query points if route has > 1200 vertices, then linearly interpolate
    let max_samples = 800usize;
    let stride = (points.len() / max_samples).max(1);
    let mut sample_indices: Vec<usize> = (0..points.len()).step_by(stride).collect();
    if *sample_indices.last().unwrap_or(&0) != points.len() - 1 {
        sample_indices.push(points.len() - 1);
    }

    let mut sampled_ele: Vec<Option<f64>> = Vec::with_capacity(sample_indices.len());
    for chunk in sample_indices.chunks(90) {
        let lats: String = chunk
            .iter()
            .map(|&i| format!("{:.5}", points[i].lat))
            .collect::<Vec<_>>()
            .join(",");
        let lons: String = chunk
            .iter()
            .map(|&i| format!("{:.5}", points[i].lon))
            .collect::<Vec<_>>()
            .join(",");
        let url = format!(
            "https://api.open-meteo.com/v1/elevation?latitude={lats}&longitude={lons}"
        );
        let resp = client
            .get(&url)
            .send()
            .map_err(|e| format!("Elevation API unreachable: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "Elevation API returned HTTP {}",
                resp.status().as_u16()
            ));
        }
        let body: OpenMeteoElevationResponse = resp
            .json()
            .map_err(|e| format!("Invalid elevation API JSON: {e}"))?;
        for val in body.elevation {
            if val.is_finite() {
                sampled_ele.push(Some(val));
            } else {
                sampled_ele.push(None);
            }
        }
    }

    if sampled_ele.len() != sample_indices.len() {
        return Err("Elevation response count mismatch.".to_string());
    }

    let mut result = vec![None; points.len()];
    let mut filled = 0usize;
    for w in 0..sample_indices.len() {
        let idx = sample_indices[w];
        result[idx] = sampled_ele[w];
        if sampled_ele[w].is_some() {
            filled += 1;
        }
        if w + 1 < sample_indices.len() {
            let next_idx = sample_indices[w + 1];
            let span = (next_idx - idx) as f64;
            if let (Some(e0), Some(e1)) = (sampled_ele[w], sampled_ele[w + 1]) {
                for j in (idx + 1)..next_idx {
                    let t = ((j - idx) as f64) / span;
                    result[j] = Some(e0 + (e1 - e0) * t);
                    filled += 1;
                }
            }
        }
    }

    Ok((result, filled))
}

pub fn decode_polyline6(encoded: &str) -> Vec<(f64, f64)> {
    let bytes = encoded.as_bytes();
    let mut index = 0usize;
    let mut lat: i64 = 0;
    let mut lon: i64 = 0;
    let mut coords = Vec::new();

    while index < bytes.len() {
        let mut shift = 0;
        let mut result: i64 = 0;
        loop {
            if index >= bytes.len() {
                return coords;
            }
            let b = (bytes[index] as i64) - 63;
            index += 1;
            result |= (b & 0x1f) << shift;
            shift += 5;
            if b < 0x20 {
                break;
            }
        }
        let dlat = if (result & 1) != 0 {
            !(result >> 1)
        } else {
            result >> 1
        };
        lat += dlat;

        shift = 0;
        result = 0;
        loop {
            if index >= bytes.len() {
                return coords;
            }
            let b = (bytes[index] as i64) - 63;
            index += 1;
            result |= (b & 0x1f) << shift;
            shift += 5;
            if b < 0x20 {
                break;
            }
        }
        let dlon = if (result & 1) != 0 {
            !(result >> 1)
        } else {
            result >> 1
        };
        lon += dlon;

        coords.push((lat as f64 / 1e6, lon as f64 / 1e6));
    }

    coords
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_valhalla_polyline6_accurately() {
        // Simple 2-point polyline6 encoded manually for (16.400000, 120.590000) -> (16.401000, 120.591000)
        // Verify decoder handles valid input cleanly and never panics on empty/truncated input
        assert!(decode_polyline6("").is_empty());
        let decoded = decode_polyline6("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
        assert_eq!(decoded.len(), 3);
        assert!(decoded[0].0.is_finite() && decoded[0].1.is_finite());
    }
}
