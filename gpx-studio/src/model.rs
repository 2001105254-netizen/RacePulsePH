use egui::Color32;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RoutePoint {
    pub lat: f64,
    pub lon: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ele: Option<f64>,
}

impl RoutePoint {
    pub fn new(lat: f64, lon: f64, ele: Option<f64>) -> Self {
        Self { lat, lon, ele }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckpointKind {
    Checkpoint,
    AidStation,
    Water,
    Medical,
    Timing,
    Hazard,
    Landmark,
    SplitKm,
}

impl CheckpointKind {
    pub const ALL: [CheckpointKind; 8] = [
        CheckpointKind::Checkpoint,
        CheckpointKind::AidStation,
        CheckpointKind::Water,
        CheckpointKind::Medical,
        CheckpointKind::Timing,
        CheckpointKind::Hazard,
        CheckpointKind::Landmark,
        CheckpointKind::SplitKm,
    ];

    pub fn label(self) -> &'static str {
        match self {
            CheckpointKind::Checkpoint => "Checkpoint",
            CheckpointKind::AidStation => "Aid Station",
            CheckpointKind::Water => "Water",
            CheckpointKind::Medical => "Medical",
            CheckpointKind::Timing => "Timing / Turn",
            CheckpointKind::Hazard => "Hazard",
            CheckpointKind::Landmark => "Landmark",
            CheckpointKind::SplitKm => "Distance Split",
        }
    }

    pub fn badge(self) -> &'static str {
        match self {
            CheckpointKind::Checkpoint => "CP",
            CheckpointKind::AidStation => "A",
            CheckpointKind::Water => "W",
            CheckpointKind::Medical => "+",
            CheckpointKind::Timing => "T",
            CheckpointKind::Hazard => "!",
            CheckpointKind::Landmark => "L",
            CheckpointKind::SplitKm => "K",
        }
    }

    pub fn gpx_type(self) -> &'static str {
        match self {
            CheckpointKind::Checkpoint => "checkpoint",
            CheckpointKind::AidStation => "aid_station",
            CheckpointKind::Water => "water",
            CheckpointKind::Medical => "medical",
            CheckpointKind::Timing => "timing",
            CheckpointKind::Hazard => "hazard",
            CheckpointKind::Landmark => "landmark",
            CheckpointKind::SplitKm => "split_km",
        }
    }

    pub fn from_gpx_type(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "aid" | "aid_station" | "aid station" | "food" => CheckpointKind::AidStation,
            "water" | "hydration" | "water_station" => CheckpointKind::Water,
            "medical" | "first_aid" | "medic" => CheckpointKind::Medical,
            "timing" | "turn" | "turnaround" | "split" | "mat" => CheckpointKind::Timing,
            "hazard" | "danger" | "caution" | "warning" => CheckpointKind::Hazard,
            "landmark" | "summit" | "poi" => CheckpointKind::Landmark,
            "split_km" | "km" | "distance_split" => CheckpointKind::SplitKm,
            _ => CheckpointKind::Checkpoint,
        }
    }

    pub fn color(self) -> Color32 {
        match self {
            CheckpointKind::Checkpoint => Color32::from_rgb(59, 130, 246),
            CheckpointKind::AidStation => Color32::from_rgb(245, 158, 11),
            CheckpointKind::Water => Color32::from_rgb(6, 182, 212),
            CheckpointKind::Medical => Color32::from_rgb(239, 68, 68),
            CheckpointKind::Timing => Color32::from_rgb(139, 92, 246),
            CheckpointKind::Hazard => Color32::from_rgb(249, 115, 22),
            CheckpointKind::Landmark => Color32::from_rgb(16, 185, 129),
            CheckpointKind::SplitKm => Color32::from_rgb(100, 116, 139),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Checkpoint {
    pub id: String,
    pub name: String,
    pub kind: CheckpointKind,
    pub lat: f64,
    pub lon: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ele: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_km: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pass_number: Option<u32>,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolMode {
    Select,
    Draw,
    Paint,
    EditVertices,
    Erase,
    AddCheckpoint,
    MoveCheckpoint,
}

impl ToolMode {
    pub fn label(self) -> &'static str {
        match self {
            ToolMode::Select => "Select / Pan",
            ToolMode::Draw => "Draw Route",
            ToolMode::Paint => "Paint Trail",
            ToolMode::EditVertices => "Edit Vertices",
            ToolMode::Erase => "Erase Route",
            ToolMode::AddCheckpoint => "Checkpoint",
            ToolMode::MoveCheckpoint => "Move Marker",
        }
    }

    pub fn shortcut(self) -> &'static str {
        match self {
            ToolMode::Select => "V",
            ToolMode::Draw => "S",
            ToolMode::Paint => "B",
            ToolMode::EditVertices => "P",
            ToolMode::Erase => "E",
            ToolMode::AddCheckpoint => "A",
            ToolMode::MoveCheckpoint => "M",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BasemapStyle {
    DarkStreets,
    OpenStreetMap,
    EsriStreets,
    Satellite,
    OpenTopo,
}

impl BasemapStyle {
    pub const ALL: [BasemapStyle; 5] = [
        BasemapStyle::DarkStreets,
        BasemapStyle::OpenStreetMap,
        BasemapStyle::EsriStreets,
        BasemapStyle::Satellite,
        BasemapStyle::OpenTopo,
    ];

    pub fn label(self) -> &'static str {
        match self {
            BasemapStyle::DarkStreets => "Dark Streets",
            BasemapStyle::OpenStreetMap => "OSM Streets",
            BasemapStyle::EsriStreets => "Esri Streets",
            BasemapStyle::Satellite => "Satellite",
            BasemapStyle::OpenTopo => "Topo Trail",
        }
    }

    pub fn cache_key(self) -> &'static str {
        match self {
            BasemapStyle::DarkStreets => "osm_dark_v1",
            BasemapStyle::OpenStreetMap => "osm_standard",
            BasemapStyle::EsriStreets => "esri_streets",
            BasemapStyle::Satellite => "esri_satellite",
            BasemapStyle::OpenTopo => "opentopomap",
        }
    }

    pub fn max_zoom(self) -> u8 {
        match self {
            BasemapStyle::OpenTopo => 17,
            BasemapStyle::Satellite | BasemapStyle::EsriStreets => 18,
            BasemapStyle::DarkStreets | BasemapStyle::OpenStreetMap => 19,
        }
    }

    pub fn tile_url(self, z: u8, x: u32, y: u32) -> String {
        let sub = ["a", "b", "c"][((x as usize) + (y as usize)) % 3];
        match self {
            BasemapStyle::DarkStreets | BasemapStyle::OpenStreetMap => {
                format!("https://tile.openstreetmap.org/{z}/{x}/{y}.png")
            }
            BasemapStyle::EsriStreets => format!(
                "https://services.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}"
            ),
            BasemapStyle::Satellite => format!(
                "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            ),
            BasemapStyle::OpenTopo => {
                format!("https://{sub}.tile.opentopomap.org/{z}/{x}/{y}.png")
            }
        }
    }

    pub fn attribution(self) -> &'static str {
        match self {
            BasemapStyle::DarkStreets | BasemapStyle::OpenStreetMap => {
                "© OpenStreetMap contributors"
            }
            BasemapStyle::EsriStreets => "Tiles © Esri Street Map",
            BasemapStyle::Satellite => "Tiles © Esri World Imagery",
            BasemapStyle::OpenTopo => "© OpenStreetMap · © OpenTopoMap (CC-BY-SA)",
        }
    }

    pub fn is_dark(self) -> bool {
        matches!(self, BasemapStyle::DarkStreets | BasemapStyle::Satellite)
    }

    pub fn apply_dark_filter(self) -> bool {
        matches!(self, BasemapStyle::DarkStreets)
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct RouteStats {
    pub total_km: f64,
    pub elevation_gain_m: f64,
    pub elevation_loss_m: f64,
    pub min_ele_m: Option<f64>,
    pub max_ele_m: Option<f64>,
    pub max_grade_pct: f64,
    pub has_elevation: bool,
    pub point_count: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RouteSnapshot {
    pub points: Vec<RoutePoint>,
    pub checkpoints: Vec<Checkpoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectDocument {
    pub format: String,
    pub version: u32,
    pub route_name: String,
    #[serde(default)]
    pub description: String,
    pub points: Vec<RoutePoint>,
    #[serde(default)]
    pub checkpoints: Vec<Checkpoint>,
}

impl ProjectDocument {
    pub const FORMAT_ID: &'static str = "racepulse-gpx-project";
    pub const CURRENT_VERSION: u32 = 1;
}
