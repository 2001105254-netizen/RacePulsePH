use crate::elevation_panel::show_elevation_panel;
use crate::geo::{
    chaikin_smooth, close_loop, compute_route_stats, erase_points_in_radius,
    generate_split_checkpoints, haversine_meters, make_out_and_back, recalculate_checkpoint_km,
    reverse_route, snap_lat_lon_to_route_candidates,
};
use crate::gpx::{
    atomic_write_utf8, clean_display_path, export_gpx, load_recent_files, parse_gpx, parse_project,
    record_recent_file, sanitize_suggested_filename, serialize_project, RecentFileEntry,
};
use crate::map_canvas::{show_map_canvas, MapAction, MapCanvasState, MapRenderParams};
use crate::model::{
    BasemapStyle, Checkpoint, CheckpointKind, ProjectDocument, RoutePoint, RouteSnapshot, ToolMode,
};
use crate::routing::{RouteJobResult, RoutingWorker};
use crate::tiles::TileManager;
use egui::{Color32, CornerRadius, Key, Modifiers, RichText, Stroke, Vec2};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_UNDO_HISTORY: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InspectorTab {
    Route,
    Checkpoints,
    Intel,
}

struct RenameDialogState {
    checkpoint_id: String,
    name: String,
    kind: CheckpointKind,
    pass_number: Option<u32>,
    notes: String,
    focus_requested: bool,
}

pub struct GpxStudioApp {
    // Route Document State
    route_name: String,
    description: String,
    points: Vec<RoutePoint>,
    checkpoints: Vec<Checkpoint>,
    current_file: Option<PathBuf>,
    current_file_kind: Option<String>,
    dirty: bool,
    undo_stack: Vec<RouteSnapshot>,
    redo_stack: Vec<RouteSnapshot>,
    next_cp_seq: u64,

    // Interactive Tool & UI State
    tool: ToolMode,
    follow_roads: bool,
    eraser_radius_m: f64,
    basemap: BasemapStyle,
    color_by_grade: bool,
    show_checkpoint_labels: bool,
    dark_mode: bool,
    show_inspector: bool,
    show_elevation: bool,
    is_fullscreen: bool,
    inspector_tab: InspectorTab,
    checkpoint_search: String,
    selected_checkpoint_id: Option<String>,
    moving_checkpoint_id: Option<String>,
    rename_dialog: Option<RenameDialogState>,

    // Subsystems
    map: MapCanvasState,
    tiles: TileManager,
    routing: RoutingWorker,
    recent_files: Vec<RecentFileEntry>,
    status_message: String,
    status_is_error: bool,
    last_title: String,
    pending_fit_on_first_frame: bool,
    pending_snapshot_path: Option<PathBuf>,
    auto_snapshot_path: Option<PathBuf>,
    auto_snapshot_started_at: Option<std::time::Instant>,
    auto_snapshot_requested: bool,
    scrub_point: Option<RoutePoint>,
    scrub_label: Option<String>,
}

impl GpxStudioApp {
    pub fn new(
        cc: &eframe::CreationContext<'_>,
        startup_file: Option<PathBuf>,
        auto_snapshot_path: Option<PathBuf>,
    ) -> Self {
        apply_theme(&cc.egui_ctx, true);

        let mut app = Self {
            route_name: "Untitled Route".to_string(),
            description: String::new(),
            points: Vec::new(),
            checkpoints: Vec::new(),
            current_file: None,
            current_file_kind: None,
            dirty: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            next_cp_seq: 1,
            tool: ToolMode::Draw,
            follow_roads: true,
            eraser_radius_m: 35.0,
            basemap: BasemapStyle::DarkStreets,
            color_by_grade: false,
            show_checkpoint_labels: true,
            dark_mode: true,
            show_inspector: true,
            show_elevation: true,
            is_fullscreen: false,
            inspector_tab: InspectorTab::Route,
            checkpoint_search: String::new(),
            selected_checkpoint_id: None,
            moving_checkpoint_id: None,
            rename_dialog: None,
            map: MapCanvasState::default(),
            tiles: TileManager::new(cc.egui_ctx.clone()),
            routing: RoutingWorker::new(cc.egui_ctx.clone()),
            recent_files: load_recent_files(),
            status_message: "Ready: Click the map to start drawing a GPX route, or press Ctrl+O to open a .gpx file.".to_string(),
            status_is_error: false,
            last_title: String::new(),
            pending_fit_on_first_frame: false,
            pending_snapshot_path: None,
            auto_snapshot_started_at: auto_snapshot_path.as_ref().map(|_| std::time::Instant::now()),
            auto_snapshot_path,
            auto_snapshot_requested: false,
            scrub_point: None,
            scrub_label: None,
        };

        if let Some(path) = startup_file {
            app.open_path(&path);
            app.pending_fit_on_first_frame = true;
        }

        app
    }

    fn set_status(&mut self, msg: impl Into<String>, is_error: bool) {
        self.status_message = msg.into();
        self.status_is_error = is_error;
    }

    fn push_undo(&mut self) {
        self.undo_stack.push(RouteSnapshot {
            points: self.points.clone(),
            checkpoints: self.checkpoints.clone(),
        });
        if self.undo_stack.len() > MAX_UNDO_HISTORY {
            self.undo_stack.remove(0);
        }
        self.redo_stack.clear();
        self.dirty = true;
    }

    fn undo(&mut self) {
        if let Some(prev) = self.undo_stack.pop() {
            self.redo_stack.push(RouteSnapshot {
                points: std::mem::replace(&mut self.points, prev.points),
                checkpoints: std::mem::replace(&mut self.checkpoints, prev.checkpoints),
            });
            recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
            self.dirty = true;
            self.set_status("Undid last change.", false);
        }
    }

    fn redo(&mut self) {
        if let Some(next) = self.redo_stack.pop() {
            self.undo_stack.push(RouteSnapshot {
                points: std::mem::replace(&mut self.points, next.points),
                checkpoints: std::mem::replace(&mut self.checkpoints, next.checkpoints),
            });
            recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
            self.dirty = true;
            self.set_status("Redid change.", false);
        }
    }

    fn new_route(&mut self) {
        if !self.points.is_empty() || !self.checkpoints.is_empty() {
            self.push_undo();
        }
        self.route_name = "Untitled Route".to_string();
        self.description.clear();
        self.points.clear();
        self.checkpoints.clear();
        self.current_file = None;
        self.current_file_kind = None;
        self.selected_checkpoint_id = None;
        self.moving_checkpoint_id = None;
        self.map.route_line_menu = None;
        self.map.checkpoint_menu = None;
        self.dirty = false;
        self.tool = ToolMode::Draw;
        self.set_status("Started a fresh route. Click on the map to place points.", false);
    }

    fn open_gpx_dialog(&mut self) {
        if let Some(path) = rfd::FileDialog::new()
            .set_title("Open GPX Route")
            .add_filter("GPX Route", &["gpx"])
            .add_filter("RacePulse Project", &["rpgpx"])
            .pick_file()
        {
            self.open_path(&path);
        }
    }

    fn open_project_dialog(&mut self) {
        if let Some(path) = rfd::FileDialog::new()
            .set_title("Open RacePulse GPX Project")
            .add_filter("RacePulse GPX Project", &["rpgpx"])
            .pick_file()
        {
            self.open_path(&path);
        }
    }

    fn open_path(&mut self, path: &Path) {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        let content = match fs::read_to_string(path) {
            Ok(c) => c,
            Err(err) => {
                self.set_status(format!("Could not read file: {err}"), true);
                return;
            }
        };

        if ext == "rpgpx" {
            match parse_project(&content) {
                Ok(doc) => {
                    self.push_undo();
                    self.route_name = doc.route_name;
                    self.description = doc.description;
                    self.points = doc.points;
                    self.checkpoints = doc.checkpoints;
                    self.current_file = Some(path.to_path_buf());
                    self.current_file_kind = Some("project".to_string());
                    self.dirty = false;
                    self.selected_checkpoint_id = None;
                    self.moving_checkpoint_id = None;
                    self.tool = ToolMode::Select;
                    self.recent_files = record_recent_file(path, "project");
                    self.map.camera.fit_route(&self.points, self.map.last_rect);
                    self.set_status(
                        format!(
                            "Opened project {} ({} pts, {} checkpoints).",
                            self.route_name,
                            self.points.len(),
                            self.checkpoints.len()
                        ),
                        false,
                    );
                }
                Err(err) => self.set_status(err, true),
            }
        } else {
            match parse_gpx(&content) {
                Ok(parsed) => {
                    self.push_undo();
                    self.route_name = parsed.route_name;
                    self.description = parsed.description;
                    self.points = parsed.points;
                    self.checkpoints = parsed.checkpoints;
                    self.current_file = Some(path.to_path_buf());
                    self.current_file_kind = Some("gpx".to_string());
                    self.dirty = false;
                    self.selected_checkpoint_id = None;
                    self.moving_checkpoint_id = None;
                    self.tool = ToolMode::Select;
                    self.recent_files = record_recent_file(path, "gpx");
                    self.map.camera.fit_route(&self.points, self.map.last_rect);
                    self.set_status(
                        format!(
                            "Opened {} ({} pts, {} checkpoints).",
                            path.file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("route.gpx"),
                            self.points.len(),
                            self.checkpoints.len()
                        ),
                        false,
                    );
                }
                Err(err) => self.set_status(err, true),
            }
        }
    }

    fn save_current(&mut self) {
        if let Some(path) = self.current_file.clone() {
            if self.current_file_kind.as_deref() == Some("project") {
                self.save_project_to_path(&path);
            } else {
                self.export_gpx_to_path(&path);
            }
        } else {
            self.export_gpx_dialog();
        }
    }

    fn export_gpx_dialog(&mut self) {
        let suggested = sanitize_suggested_filename(&self.route_name, "gpx");
        if let Some(path) = rfd::FileDialog::new()
            .set_title("Export GPX 1.1 Route")
            .set_file_name(&suggested)
            .add_filter("GPX 1.1 Route", &["gpx"])
            .save_file()
        {
            self.export_gpx_to_path(&path);
        }
    }

    fn export_gpx_to_path(&mut self, path: &Path) {
        match export_gpx(
            &self.route_name,
            &self.description,
            &self.points,
            &self.checkpoints,
        ) {
            Ok(xml) => match atomic_write_utf8(path, &xml) {
                Ok(()) => {
                    self.current_file = Some(path.to_path_buf());
                    self.current_file_kind = Some("gpx".to_string());
                    self.dirty = false;
                    self.recent_files = record_recent_file(path, "gpx");
                    self.set_status(
                        format!(
                            "Saved GPX to {} ({} pts, {} checkpoints).",
                            path.file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("route.gpx"),
                            self.points.len(),
                            self.checkpoints.len()
                        ),
                        false,
                    );
                }
                Err(err) => self.set_status(err, true),
            },
            Err(err) => self.set_status(err, true),
        }
    }

    fn save_project_dialog(&mut self) {
        let suggested = sanitize_suggested_filename(&self.route_name, "rpgpx");
        if let Some(path) = rfd::FileDialog::new()
            .set_title("Save RacePulse GPX Project")
            .set_file_name(&suggested)
            .add_filter("RacePulse GPX Project", &["rpgpx"])
            .save_file()
        {
            self.save_project_to_path(&path);
        }
    }

    fn save_project_to_path(&mut self, path: &Path) {
        let doc = ProjectDocument {
            format: ProjectDocument::FORMAT_ID.to_string(),
            version: ProjectDocument::CURRENT_VERSION,
            route_name: self.route_name.clone(),
            description: self.description.clone(),
            points: self.points.clone(),
            checkpoints: self.checkpoints.clone(),
        };
        match serialize_project(&doc).and_then(|json| atomic_write_utf8(path, &json)) {
            Ok(()) => {
                self.current_file = Some(path.to_path_buf());
                self.current_file_kind = Some("project".to_string());
                self.dirty = false;
                self.recent_files = record_recent_file(path, "project");
                self.set_status(
                    format!(
                        "Saved project {}.",
                        path.file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("route.rpgpx")
                    ),
                    false,
                );
            }
            Err(err) => self.set_status(err, true),
        }
    }

    fn add_checkpoint(
        &mut self,
        lat: f64,
        lon: f64,
        kind: CheckpointKind,
        open_rename: bool,
        pass_number: Option<u32>,
        route_km: Option<f64>,
    ) {
        self.push_undo();
        let seq = self.next_cp_seq;
        self.next_cp_seq += 1;
        let id = format!("cp-{seq}-{}", self.checkpoints.len() + 1);
        let default_name = format!("{} {}", kind.label(), self.checkpoints.len() + 1);
        self.checkpoints.push(Checkpoint {
            id: id.clone(),
            name: default_name.clone(),
            kind,
            lat,
            lon,
            ele: None,
            route_km,
            pass_number,
            notes: String::new(),
        });
        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
        self.selected_checkpoint_id = Some(id.clone());

        if open_rename {
            self.open_rename_dialog(&id);
        } else {
            let pass_note = match pass_number {
                Some(p) if p > 1 => format!(" (Pass {p})"),
                _ => String::new(),
            };
            self.set_status(format!("Added {default_name}{pass_note}."), false);
        }
    }

    fn open_rename_dialog(&mut self, id: &str) {
        if let Some(cp) = self.checkpoints.iter().find(|c| c.id == id) {
            self.rename_dialog = Some(RenameDialogState {
                checkpoint_id: cp.id.clone(),
                name: cp.name.clone(),
                kind: cp.kind,
                pass_number: cp.pass_number,
                notes: cp.notes.clone(),
                focus_requested: true,
            });
        }
    }

    fn delete_checkpoint(&mut self, id: &str) {
        if let Some(idx) = self.checkpoints.iter().position(|c| c.id == id) {
            self.push_undo();
            let removed = self.checkpoints.remove(idx);
            if self.selected_checkpoint_id.as_deref() == Some(id) {
                self.selected_checkpoint_id = None;
            }
            if self.moving_checkpoint_id.as_deref() == Some(id) {
                self.moving_checkpoint_id = None;
                self.tool = ToolMode::Select;
            }
            self.set_status(
                format!("Deleted checkpoint '{}'. Press Ctrl+Z to undo.", removed.name),
                false,
            );
        }
    }

    fn apply_route_transform(&mut self, label: &str, f: impl FnOnce(&mut Self)) {
        if self.points.len() < 2 {
            self.set_status("Draw at least 2 points first.", true);
            return;
        }
        self.push_undo();
        f(self);
        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
        self.set_status(label.to_string(), false);
    }

    fn poll_background_jobs(&mut self) {
        for result in self.routing.poll() {
            match result {
                RouteJobResult::RouteLeg { points, mode, .. } => {
                    if points.len() >= 2 {
                        self.push_undo();
                        // Skip first point if it matches current tail
                        for pt in points.into_iter().skip(1) {
                            self.points.push(pt);
                        }
                        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                        self.set_status(
                            format!("Added leg ({mode}) · {} pts total.", self.points.len()),
                            false,
                        );
                    }
                }
                RouteJobResult::ElevationFilled {
                    elevations,
                    filled_count,
                    ..
                } => {
                    if elevations.len() == self.points.len() {
                        self.push_undo();
                        for (pt, ele) in self.points.iter_mut().zip(elevations.into_iter()) {
                            if ele.is_some() {
                                pt.ele = ele;
                            }
                        }
                        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                        self.set_status(
                            format!("Populated DEM elevation on {filled_count} points."),
                            false,
                        );
                    }
                }
                RouteJobResult::Error { message, .. } => {
                    self.set_status(message, true);
                }
            }
        }
    }

    fn handle_shortcuts_and_drops(&mut self, ctx: &egui::Context) {
        // Drag-and-drop .gpx or .rpgpx files onto native window
        let dropped: Vec<PathBuf> = ctx.input(|i| {
            i.raw
                .dropped_files
                .iter()
                .filter_map(|f| f.path.clone())
                .collect()
        });
        if let Some(first) = dropped.first() {
            self.open_path(first);
        }

        // Skip single-key tool shortcuts when user is typing in a text field
        let text_editing = ctx.wants_keyboard_input();

        let mut toggle_fullscreen = false;
        ctx.input(|i| {
            let ctrl = i.modifiers.command || i.modifiers.ctrl;
            let shift = i.modifiers.shift;

            if ctrl && i.key_pressed(Key::O) {
                self.open_gpx_dialog();
            } else if ctrl && shift && i.key_pressed(Key::S) {
                self.export_gpx_dialog();
            } else if ctrl && i.key_pressed(Key::S) {
                self.save_current();
            } else if ctrl && i.key_pressed(Key::N) {
                self.new_route();
            } else if ctrl && i.key_pressed(Key::Z) && !shift {
                self.undo();
            } else if ctrl && (i.key_pressed(Key::Y) || (shift && i.key_pressed(Key::Z))) {
                self.redo();
            }

            if i.key_pressed(Key::F11) {
                toggle_fullscreen = true;
            }

            if i.key_pressed(Key::Escape) {
                if self.rename_dialog.is_some() {
                    self.rename_dialog = None;
                } else if self.map.route_line_menu.is_some()
                    || self.map.pass_picker_menu.is_some()
                    || self.map.checkpoint_menu.is_some()
                {
                    self.map.route_line_menu = None;
                    self.map.pass_picker_menu = None;
                    self.map.checkpoint_menu = None;
                } else if self.moving_checkpoint_id.is_some() {
                    self.moving_checkpoint_id = None;
                    self.tool = ToolMode::Select;
                    self.set_status("Cancelled checkpoint move.", false);
                } else if self.tool != ToolMode::Select {
                    self.tool = ToolMode::Select;
                } else if self.is_fullscreen {
                    toggle_fullscreen = true;
                }
            }

            if !text_editing && i.modifiers == Modifiers::NONE {
                if i.key_pressed(Key::V) {
                    self.tool = ToolMode::Select;
                } else if i.key_pressed(Key::S) {
                    self.tool = ToolMode::Draw;
                } else if i.key_pressed(Key::B) {
                    self.tool = ToolMode::Paint;
                } else if i.key_pressed(Key::P) {
                    self.tool = ToolMode::EditVertices;
                } else if i.key_pressed(Key::E) {
                    self.tool = ToolMode::Erase;
                } else if i.key_pressed(Key::A) {
                    self.tool = ToolMode::AddCheckpoint;
                } else if i.key_pressed(Key::R) {
                    self.follow_roads = !self.follow_roads;
                } else if i.key_pressed(Key::F) {
                    self.map.camera.fit_route(&self.points, self.map.last_rect);
                } else if i.key_pressed(Key::I) {
                    self.show_inspector = !self.show_inspector;
                } else if i.key_pressed(Key::G) {
                    self.show_elevation = !self.show_elevation;
                } else if i.key_pressed(Key::Delete) {
                    if let Some(sel) = self.selected_checkpoint_id.clone() {
                        self.delete_checkpoint(&sel);
                    }
                }
            }
        });

        if toggle_fullscreen {
            self.is_fullscreen = !self.is_fullscreen;
            ctx.send_viewport_cmd(egui::ViewportCommand::Fullscreen(self.is_fullscreen));
        }
    }

    fn handle_map_actions(&mut self, actions: Vec<MapAction>) {
        for action in actions {
            match action {
                MapAction::DrawClick { lat, lon } => {
                    let target = RoutePoint::new(lat, lon, None);
                    if self.follow_roads && !self.points.is_empty() {
                        let from = self.points.last().unwrap().clone();
                        self.routing.request_road_leg(from, target);
                    } else {
                        self.push_undo();
                        self.points.push(target);
                        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                        self.set_status(
                            format!("Added route point ({} pts total).", self.points.len()),
                            false,
                        );
                    }
                }
                MapAction::PaintPoint {
                    lat,
                    lon,
                    start_stroke,
                } => {
                    if start_stroke {
                        self.push_undo();
                    }
                    let should_push = self
                        .points
                        .last()
                        .map(|last| haversine_meters(last.lat, last.lon, lat, lon) >= 6.0)
                        .unwrap_or(true);
                    if should_push {
                        self.points.push(RoutePoint::new(lat, lon, None));
                        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                    }
                }
                MapAction::EraseAt {
                    lat,
                    lon,
                    start_stroke,
                } => {
                    let (next_pts, removed) =
                        erase_points_in_radius(&self.points, lat, lon, self.eraser_radius_m);
                    if removed > 0 {
                        if start_stroke {
                            self.push_undo();
                        }
                        self.points = next_pts;
                        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                        self.set_status(
                            format!(
                                "Erased {removed} vertices within {:.0} m ({} pts left).",
                                self.eraser_radius_m,
                                self.points.len()
                            ),
                            false,
                        );
                    }
                }
                MapAction::InsertVertex {
                    segment_index,
                    lat,
                    lon,
                    ele,
                } => {
                    if segment_index < self.points.len() {
                        self.push_undo();
                        self.points
                            .insert(segment_index + 1, RoutePoint::new(lat, lon, ele));
                        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                        self.set_status("Inserted route vertex.", false);
                    }
                }
                MapAction::MoveVertex {
                    index,
                    lat,
                    lon,
                    start_drag,
                } => {
                    if index < self.points.len() {
                        if start_drag {
                            self.push_undo();
                        }
                        if let Some(pt) = self.points.get_mut(index) {
                            pt.lat = lat;
                            pt.lon = lon;
                        }
                        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                    }
                }
                MapAction::DeleteVertex { index } => {
                    if index < self.points.len() {
                        self.push_undo();
                        self.points.remove(index);
                        if self.points.len() == 1 {
                            self.points.clear();
                        }
                        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                        self.set_status("Deleted route vertex.", false);
                    }
                }
                MapAction::AddCheckpoint {
                    lat,
                    lon,
                    kind,
                    open_rename,
                    pass_number,
                    route_km,
                } => {
                    self.add_checkpoint(lat, lon, kind, open_rename, pass_number, route_km);
                }
                MapAction::SelectCheckpoint { id } => {
                    self.selected_checkpoint_id = id;
                }
                MapAction::MoveCheckpointTo {
                    id,
                    lat,
                    lon,
                    pass_number,
                    route_km,
                } => {
                    if let Some(idx) = self.checkpoints.iter().position(|c| c.id == id) {
                        self.push_undo();
                        self.checkpoints[idx].lat = lat;
                        self.checkpoints[idx].lon = lon;
                        self.checkpoints[idx].pass_number = pass_number;
                        self.checkpoints[idx].route_km = route_km;
                        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                        let moved_name = self.checkpoints[idx].name.clone();
                        let pass_note = match self.checkpoints[idx].pass_number {
                            Some(p) if p > 1 => format!(" (Pass {p})"),
                            _ => String::new(),
                        };
                        self.moving_checkpoint_id = None;
                        self.tool = ToolMode::Select;
                        self.set_status(
                            format!("Moved checkpoint '{moved_name}'{pass_note}."),
                            false,
                        );
                    }
                }
                MapAction::ChangeCheckpointPass {
                    id,
                    pass_number,
                    route_km,
                    lat,
                    lon,
                } => {
                    if let Some(idx) = self.checkpoints.iter().position(|c| c.id == id) {
                        self.push_undo();
                        self.checkpoints[idx].pass_number = Some(pass_number);
                        self.checkpoints[idx].route_km = Some(route_km);
                        self.checkpoints[idx].lat = lat;
                        self.checkpoints[idx].lon = lon;
                        recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                        let cp_name = self.checkpoints[idx].name.clone();
                        self.set_status(
                            format!("Moved '{cp_name}' to Pass {pass_number} (KM {route_km:.2})."),
                            false,
                        );
                    }
                }
                MapAction::OpenRenameCheckpoint { id } => {
                    self.open_rename_dialog(&id);
                }
                MapAction::ChangeCheckpointKind { id, kind } => {
                    if let Some(idx) = self.checkpoints.iter().position(|c| c.id == id) {
                        self.push_undo();
                        self.checkpoints[idx].kind = kind;
                        self.set_status(
                            format!(
                                "Updated '{}' to {}.",
                                self.checkpoints[idx].name,
                                kind.label()
                            ),
                            false,
                        );
                    }
                }
                MapAction::StartMoveCheckpoint { id } => {
                    self.selected_checkpoint_id = Some(id.clone());
                    self.moving_checkpoint_id = Some(id);
                    self.tool = ToolMode::MoveCheckpoint;
                    self.set_status(
                        "Click the new map location to move the checkpoint (Esc to cancel).",
                        false,
                    );
                }
                MapAction::DeleteCheckpoint { id } => {
                    self.delete_checkpoint(&id);
                }
                MapAction::CenterOn { lat, lon } => {
                    self.map.camera.center_lat = lat;
                    self.map.camera.center_lon = lon;
                    if self.map.camera.zoom < 15.0 {
                        self.map.camera.zoom = 15.5;
                    }
                }
                MapAction::FitRoute => {
                    self.map.camera.fit_route(&self.points, self.map.last_rect);
                }
            }
        }
    }

    fn show_menu_bar(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::top("native_menu_bar").show(ctx, |ui| {
            egui::menu::bar(ui, |ui| {
                ui.menu_button("File", |ui| {
                    if ui.button("New Route (Ctrl+N)").clicked() {
                        self.new_route();
                        ui.close_menu();
                    }
                    if ui.button("Open GPX / Project... (Ctrl+O)").clicked() {
                        self.open_gpx_dialog();
                        ui.close_menu();
                    }
                    if ui.button("Open .rpgpx Project...").clicked() {
                        self.open_project_dialog();
                        ui.close_menu();
                    }
                    ui.menu_button("Recent Files", |ui| {
                        if self.recent_files.is_empty() {
                            ui.label("No recent files yet");
                        } else {
                            let recents = self.recent_files.clone();
                            for item in recents {
                                let label = format!("{} [{}]", item.name, item.kind.to_uppercase());
                                if ui.button(label).on_hover_text(&item.path).clicked() {
                                    self.open_path(Path::new(&item.path));
                                    ui.close_menu();
                                }
                            }
                        }
                    });
                    ui.separator();
                    if ui.button("Save (Ctrl+S)").clicked() {
                        self.save_current();
                        ui.close_menu();
                    }
                    if ui.button("Export GPX 1.1 As... (Ctrl+Shift+S)").clicked() {
                        self.export_gpx_dialog();
                        ui.close_menu();
                    }
                    if ui.button("Save Project (.rpgpx)...").clicked() {
                        self.save_project_dialog();
                        ui.close_menu();
                    }
                    if ui.button("Save Map Snapshot (PNG)...").clicked() {
                        let suggested = sanitize_suggested_filename(&self.route_name, "png");
                        if let Some(path) = rfd::FileDialog::new()
                            .set_title("Save Map Snapshot (PNG)")
                            .set_file_name(&suggested)
                            .add_filter("PNG Image", &["png"])
                            .save_file()
                        {
                            self.pending_snapshot_path = Some(path);
                            ctx.send_viewport_cmd(egui::ViewportCommand::Screenshot(
                                egui::UserData::default(),
                            ));
                        }
                        ui.close_menu();
                    }
                    ui.separator();
                    if ui.button("Exit").clicked() {
                        ctx.send_viewport_cmd(egui::ViewportCommand::Close);
                    }
                });

                ui.menu_button("Edit", |ui| {
                    if ui
                        .add_enabled(!self.undo_stack.is_empty(), egui::Button::new("Undo (Ctrl+Z)"))
                        .clicked()
                    {
                        self.undo();
                        ui.close_menu();
                    }
                    if ui
                        .add_enabled(!self.redo_stack.is_empty(), egui::Button::new("Redo (Ctrl+Y)"))
                        .clicked()
                    {
                        self.redo();
                        ui.close_menu();
                    }
                    ui.separator();
                    if ui.button("Clear All Checkpoints").clicked() {
                        if !self.checkpoints.is_empty() {
                            self.push_undo();
                            self.checkpoints.clear();
                            self.selected_checkpoint_id = None;
                            self.set_status("Cleared all checkpoints.", false);
                        }
                        ui.close_menu();
                    }
                    if ui.button("Clear Route Geometry").clicked() {
                        if !self.points.is_empty() {
                            self.push_undo();
                            self.points.clear();
                            recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                            self.set_status("Cleared route line.", false);
                        }
                        ui.close_menu();
                    }
                });

                ui.menu_button("Route", |ui| {
                    if ui.button("Reverse Route Direction").clicked() {
                        self.apply_route_transform("Reversed route direction.", |app| {
                            reverse_route(&mut app.points);
                        });
                        ui.close_menu();
                    }
                    if ui.button("Smooth Route (Chaikin)").clicked() {
                        self.apply_route_transform("Smoothed route geometry.", |app| {
                            app.points = chaikin_smooth(&app.points, 1);
                        });
                        ui.close_menu();
                    }
                    if ui.button("Mirror Out & Back").clicked() {
                        self.apply_route_transform("Mirrored route into Out & Back.", |app| {
                            app.points = make_out_and_back(&app.points);
                        });
                        ui.close_menu();
                    }
                    if ui.button("Close Loop to Start").clicked() {
                        self.apply_route_transform("Closed route loop back to Start.", |app| {
                            app.points = close_loop(&app.points);
                        });
                        ui.close_menu();
                    }
                    ui.separator();
                    if ui.button("Auto-Generate 1 km Splits").clicked() {
                        self.apply_route_transform("Generated 1 km split markers.", |app| {
                            app.checkpoints =
                                generate_split_checkpoints(&app.points, 1.0, &app.checkpoints);
                        });
                        ui.close_menu();
                    }
                    if ui.button("Auto-Generate 5 km Splits").clicked() {
                        self.apply_route_transform("Generated 5 km split markers.", |app| {
                            app.checkpoints =
                                generate_split_checkpoints(&app.points, 5.0, &app.checkpoints);
                        });
                        ui.close_menu();
                    }
                    ui.separator();
                    if ui.button("Fill DEM Elevation (Open-Meteo)").clicked() {
                        if self.points.len() >= 2 {
                            self.routing.request_fill_elevation(self.points.clone());
                        } else {
                            self.set_status("Draw at least 2 points before sampling DEM.", true);
                        }
                        ui.close_menu();
                    }
                    if ui.button("Fit Map to Route (F)").clicked() {
                        self.map.camera.fit_route(&self.points, self.map.last_rect);
                        ui.close_menu();
                    }
                });

                ui.menu_button("Basemap", |ui| {
                    for style in BasemapStyle::ALL {
                        if ui
                            .selectable_label(self.basemap == style, style.label())
                            .clicked()
                        {
                            self.basemap = style;
                            ui.close_menu();
                        }
                    }
                    ui.separator();
                    ui.checkbox(&mut self.color_by_grade, "Color Route by Elevation Grade");
                    ui.checkbox(&mut self.show_checkpoint_labels, "Always Show Checkpoint Labels");
                    if ui.button("Retry Failed Map Tiles").clicked() {
                        self.tiles.clear_failed();
                        ui.close_menu();
                    }
                });

                ui.menu_button("View", |ui| {
                    if ui.checkbox(&mut self.show_inspector, "Right Inspector (I)").clicked() {}
                    if ui
                        .checkbox(&mut self.show_elevation, "Elevation Profile (G)")
                        .clicked()
                    {}
                    ui.separator();
                    if ui.checkbox(&mut self.dark_mode, "Dark Theme").changed() {
                        apply_theme(ctx, self.dark_mode);
                    }
                    if ui
                        .button(if self.is_fullscreen {
                            "Exit Fullscreen (F11)"
                        } else {
                            "Fullscreen (F11)"
                        })
                        .clicked()
                    {
                        self.is_fullscreen = !self.is_fullscreen;
                        ctx.send_viewport_cmd(egui::ViewportCommand::Fullscreen(self.is_fullscreen));
                        ui.close_menu();
                    }
                });
            });
        });
    }

    fn show_top_toolbar(&mut self, ctx: &egui::Context, stats: &crate::model::RouteStats) {
        egui::TopBottomPanel::top("studio_toolbar")
            .frame(
                egui::Frame::side_top_panel(&ctx.style())
                    .inner_margin(egui::Margin::symmetric(10, 6)),
            )
            .show(ctx, |ui| {
                ui.horizontal_wrapped(|ui| {
                    // Telemetry summary badge
                    let ele_summary = if stats.has_elevation {
                        format!(
                            "+{:.0}m / -{:.0}m · Max {:.1}%",
                            stats.elevation_gain_m, stats.elevation_loss_m, stats.max_grade_pct
                        )
                    } else {
                        "No DEM".to_string()
                    };
                    egui::Frame::NONE
                        .fill(if self.dark_mode {
                            Color32::from_rgb(20, 27, 38)
                        } else {
                            Color32::from_rgb(226, 232, 240)
                        })
                        .stroke(Stroke::new(1.0_f32, Color32::from_rgb(71, 85, 105)))
                        .corner_radius(CornerRadius::same(6))
                        .inner_margin(egui::Margin::symmetric(8, 4))
                        .show(ui, |ui| {
                            ui.horizontal(|ui| {
                                ui.label(
                                    RichText::new(format!("{:.2} km", stats.total_km))
                                        .strong()
                                        .color(Color32::from_rgb(249, 115, 22)),
                                );
                                ui.label(RichText::new(format!(
                                    "· {ele_summary} · {} pts · {} CPs",
                                    stats.point_count,
                                    self.checkpoints.len()
                                )));
                            });
                        });

                    ui.separator();

                    if ui.button("Open GPX").on_hover_text("Ctrl+O").clicked() {
                        self.open_gpx_dialog();
                    }
                    let export_btn = egui::Button::new(
                        RichText::new("Export GPX").strong().color(Color32::WHITE),
                    )
                    .fill(Color32::from_rgb(234, 88, 12));
                    if ui
                        .add(export_btn)
                        .on_hover_text("Export GPX 1.1 file (Ctrl+Shift+S)")
                        .clicked()
                    {
                        self.export_gpx_dialog();
                    }

                    ui.separator();

                    if ui
                        .add_enabled(!self.undo_stack.is_empty(), egui::Button::new("Undo"))
                        .on_hover_text("Ctrl+Z")
                        .clicked()
                    {
                        self.undo();
                    }
                    if ui
                        .add_enabled(!self.redo_stack.is_empty(), egui::Button::new("Redo"))
                        .on_hover_text("Ctrl+Y")
                        .clicked()
                    {
                        self.redo();
                    }

                    ui.separator();

                    let road_btn = egui::Button::new(if self.follow_roads {
                        "Follow Roads: ON"
                    } else {
                        "Direct Line"
                    })
                    .fill(if self.follow_roads {
                        Color32::from_rgb(14, 116, 144)
                    } else {
                        ui.visuals().widgets.inactive.bg_fill
                    });
                    if ui
                        .add(road_btn)
                        .on_hover_text("Snap Draw clicks along pedestrian roads & trails (R)")
                        .clicked()
                    {
                        self.follow_roads = !self.follow_roads;
                    }

                    egui::ComboBox::from_id_salt("basemap_picker")
                        .selected_text(self.basemap.label())
                        .width(118.0)
                        .show_ui(ui, |ui| {
                            for style in BasemapStyle::ALL {
                                ui.selectable_value(&mut self.basemap, style, style.label());
                            }
                        });

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let fs_btn = egui::Button::new(if self.is_fullscreen {
                            "Exit Fullscreen"
                        } else {
                            "Fullscreen"
                        });
                        if ui.add(fs_btn).on_hover_text("F11").clicked() {
                            self.is_fullscreen = !self.is_fullscreen;
                            ctx.send_viewport_cmd(egui::ViewportCommand::Fullscreen(
                                self.is_fullscreen,
                            ));
                        }
                        if ui
                            .selectable_label(self.show_inspector, "Inspector")
                            .on_hover_text("Toggle right inspector (I)")
                            .clicked()
                        {
                            self.show_inspector = !self.show_inspector;
                        }
                        if ui
                            .selectable_label(self.show_elevation, "Elevation")
                            .on_hover_text("Toggle elevation profile (G)")
                            .clicked()
                        {
                            self.show_elevation = !self.show_elevation;
                        }
                    });
                });
            });
    }

    fn show_left_tool_dock(&mut self, ctx: &egui::Context) {
        egui::SidePanel::left("left_tool_dock")
            .resizable(false)
            .exact_width(134.0)
            .show(ctx, |ui| {
                egui::ScrollArea::vertical().show(ui, |ui| {
                    ui.add_space(4.0);
                    ui.label(RichText::new("TOOLS").strong().size(11.0));
                    ui.add_space(4.0);

                    let tools = [
                        ToolMode::Select,
                        ToolMode::Draw,
                        ToolMode::Paint,
                        ToolMode::EditVertices,
                        ToolMode::Erase,
                        ToolMode::AddCheckpoint,
                    ];

                    for tool in tools {
                        let active = self.tool == tool;
                        let fill = if active {
                            if tool == ToolMode::Erase {
                                Color32::from_rgb(185, 28, 28)
                            } else {
                                Color32::from_rgb(234, 88, 12)
                            }
                        } else {
                            ui.visuals().widgets.inactive.bg_fill
                        };
                        let text_color = if active {
                            Color32::WHITE
                        } else {
                            ui.visuals().text_color()
                        };
                        let label = format!("[{}] {}", tool.shortcut(), tool.label());
                        let btn = egui::Button::new(
                            RichText::new(label).size(11.5).color(text_color),
                        )
                        .fill(fill);
                        if ui
                            .add_sized([ui.available_width(), 28.0], btn)
                            .clicked()
                        {
                            self.tool = tool;
                            if tool != ToolMode::MoveCheckpoint {
                                self.moving_checkpoint_id = None;
                            }
                        }
                        ui.add_space(2.0);
                    }

                    // Eraser radius presets right under Erase tool
                    if self.tool == ToolMode::Erase {
                        ui.add_space(4.0);
                        ui.label(RichText::new("Eraser Radius").size(10.5));
                        ui.horizontal_wrapped(|ui| {
                            for radius in [15.0, 25.0, 50.0, 100.0] {
                                let selected = (self.eraser_radius_m - radius).abs() < 1.0;
                                if ui
                                    .selectable_label(selected, format!("{:.0}m", radius))
                                    .clicked()
                                {
                                    self.eraser_radius_m = radius;
                                }
                            }
                        });
                    }

                    ui.separator();
                    ui.label(RichText::new("COURSE OPS").strong().size(11.0));
                    ui.add_space(4.0);

                    let full_w = ui.available_width();
                    if ui
                        .add_sized([full_w, 25.0], egui::Button::new("Fill DEM"))
                        .on_hover_text("Sample real terrain elevation for every point")
                        .clicked()
                    {
                        if self.points.len() >= 2 {
                            self.routing.request_fill_elevation(self.points.clone());
                        } else {
                            self.set_status("Draw at least 2 points first.", true);
                        }
                    }
                    if ui
                        .add_sized([full_w, 25.0], egui::Button::new("Smooth"))
                        .on_hover_text("Chaikin corner smoothing")
                        .clicked()
                    {
                        self.apply_route_transform("Smoothed route geometry.", |app| {
                            app.points = chaikin_smooth(&app.points, 1);
                        });
                    }
                    if ui
                        .add_sized([full_w, 25.0], egui::Button::new("Reverse"))
                        .clicked()
                    {
                        self.apply_route_transform("Reversed route direction.", |app| {
                            reverse_route(&mut app.points);
                        });
                    }
                    if ui
                        .add_sized([full_w, 25.0], egui::Button::new("Out & Back"))
                        .clicked()
                    {
                        self.apply_route_transform("Mirrored into Out & Back course.", |app| {
                            app.points = make_out_and_back(&app.points);
                        });
                    }
                    if ui
                        .add_sized([full_w, 25.0], egui::Button::new("Close Loop"))
                        .clicked()
                    {
                        self.apply_route_transform("Closed route loop to Start.", |app| {
                            app.points = close_loop(&app.points);
                        });
                    }
                    if ui
                        .add_sized([full_w, 25.0], egui::Button::new("Auto 1K"))
                        .on_hover_text("Place automatic 1 km distance markers")
                        .clicked()
                    {
                        self.apply_route_transform("Generated 1 km split markers.", |app| {
                            app.checkpoints =
                                generate_split_checkpoints(&app.points, 1.0, &app.checkpoints);
                        });
                    }
                    if ui
                        .add_sized([full_w, 25.0], egui::Button::new("Fit Route"))
                        .on_hover_text("Center and zoom to fit the whole route (F)")
                        .clicked()
                    {
                        self.map.camera.fit_route(&self.points, self.map.last_rect);
                    }
                });
            });
    }

    fn show_right_inspector(&mut self, ctx: &egui::Context, stats: &crate::model::RouteStats) {
        if !self.show_inspector {
            return;
        }
        egui::SidePanel::right("right_inspector")
            .resizable(true)
            .default_width(300.0)
            .min_width(250.0)
            .max_width(420.0)
            .show(ctx, |ui| {
                ui.add_space(4.0);
                ui.horizontal(|ui| {
                    ui.selectable_value(&mut self.inspector_tab, InspectorTab::Route, "Route & GPX");
                    ui.selectable_value(
                        &mut self.inspector_tab,
                        InspectorTab::Checkpoints,
                        format!("Checkpoints ({})", self.checkpoints.len()),
                    );
                    ui.selectable_value(&mut self.inspector_tab, InspectorTab::Intel, "Intel");
                });
                ui.separator();

                egui::ScrollArea::vertical().show(ui, |ui| match self.inspector_tab {
                    InspectorTab::Route => self.show_route_tab(ui, stats),
                    InspectorTab::Checkpoints => self.show_checkpoints_tab(ui),
                    InspectorTab::Intel => self.show_intel_tab(ui, stats),
                });
            });
    }

    fn show_route_tab(&mut self, ui: &mut egui::Ui, stats: &crate::model::RouteStats) {
        ui.label(RichText::new("Route Name").strong());
        if ui
            .add(egui::TextEdit::singleline(&mut self.route_name).desired_width(f32::INFINITY))
            .changed()
        {
            self.dirty = true;
        }

        ui.add_space(6.0);
        ui.label(RichText::new("Description / Notes").strong());
        if ui
            .add(
                egui::TextEdit::multiline(&mut self.description)
                    .desired_rows(2)
                    .desired_width(f32::INFINITY),
            )
            .changed()
        {
            self.dirty = true;
        }

        ui.add_space(10.0);
        ui.label(RichText::new("Telemetry").strong());
        egui::Grid::new("route_stats_grid")
            .num_columns(2)
            .spacing([12.0, 6.0])
            .show(ui, |ui| {
                ui.label("Distance");
                ui.label(RichText::new(format!("{:.2} km", stats.total_km)).strong());
                ui.end_row();

                ui.label("Elevation Gain");
                ui.label(format!("+{:.0} m", stats.elevation_gain_m));
                ui.end_row();

                ui.label("Elevation Loss");
                ui.label(format!("-{:.0} m", stats.elevation_loss_m));
                ui.end_row();

                ui.label("Max Grade");
                ui.label(format!("{:.1}%", stats.max_grade_pct));
                ui.end_row();

                ui.label("Elevation Range");
                let range = match (stats.min_ele_m, stats.max_ele_m) {
                    (Some(lo), Some(hi)) => format!("{:.0} m to {:.0} m", lo, hi),
                    _ => "Run Fill DEM".to_string(),
                };
                ui.label(range);
                ui.end_row();

                ui.label("Track Vertices");
                ui.label(format!("{}", stats.point_count));
                ui.end_row();
            });

        ui.add_space(10.0);
        ui.checkbox(&mut self.color_by_grade, "Color Route by Elevation Grade");
        ui.checkbox(&mut self.show_checkpoint_labels, "Always Show Checkpoint Labels");

        ui.add_space(10.0);
        ui.separator();
        ui.label(RichText::new("Quick Jump (Philippines Venues)").strong());
        ui.add_space(4.0);
        let presets = [
            ("Baguio Burnham", 16.4120, 120.5930, 14.5),
            ("Cebu IT Park", 10.3304, 123.9064, 14.0),
            ("Bukidnon Malaybalay", 8.1575, 125.1277, 13.5),
            ("BGC Taguig", 14.5507, 121.0504, 14.5),
            ("Clark Parade Grounds", 15.1846, 120.5256, 14.0),
            ("Davao Coastal", 7.0510, 125.5960, 13.5),
        ];
        ui.horizontal_wrapped(|ui| {
            for (name, lat, lon, zoom) in presets {
                if ui.small_button(name).clicked() {
                    self.map.camera.center_lat = lat;
                    self.map.camera.center_lon = lon;
                    self.map.camera.zoom = zoom;
                    self.set_status(format!("Centered map on {name}."), false);
                }
            }
        });

        ui.add_space(10.0);
        ui.separator();
        ui.label(RichText::new("Quick Tips").strong());
        ui.label(
            RichText::new(
                "• Draw (S): Click map points (toggle Follow Roads for trails/streets).\n\
                 • Select (V): Click directly on the orange route line to drop checkpoints or insert vertices.\n\
                 • Right-click any checkpoint marker on the map to Rename, Move, switch type, or Delete.\n\
                 • Drag & drop any .gpx or .rpgpx file onto this window to open it.",
            )
            .size(11.5),
        );
    }

    fn show_checkpoints_tab(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.add(
                egui::TextEdit::singleline(&mut self.checkpoint_search)
                    .hint_text("Filter checkpoints...")
                    .desired_width(ui.available_width() - 62.0),
            );
            if ui.button("+ Drop").on_hover_text("Activate Add Checkpoint tool (A)").clicked() {
                self.tool = ToolMode::AddCheckpoint;
            }
        });

        ui.add_space(6.0);
        if self.checkpoints.is_empty() {
            ui.label(
                RichText::new(
                    "No checkpoints yet. Switch to Select (V) and click the route line, or press A to place one on the map.",
                )
                .size(12.0),
            );
            return;
        }

        let query = self.checkpoint_search.trim().to_ascii_lowercase();
        let mut indices: Vec<usize> = (0..self.checkpoints.len())
            .filter(|&i| {
                query.is_empty()
                    || self.checkpoints[i]
                        .name
                        .to_ascii_lowercase()
                        .contains(&query)
                    || self.checkpoints[i]
                        .kind
                        .label()
                        .to_ascii_lowercase()
                        .contains(&query)
            })
            .collect();

        indices.sort_by(|&a, &b| {
            let ka = self.checkpoints[a].route_km.unwrap_or(f64::INFINITY);
            let kb = self.checkpoints[b].route_km.unwrap_or(f64::INFINITY);
            ka.total_cmp(&kb)
        });

        let mut pending_rename: Option<String> = None;
        let mut pending_move: Option<String> = None;
        let mut pending_delete: Option<String> = None;
        let mut pending_center: Option<(String, f64, f64)> = None;

        for idx in indices {
            let cp = &self.checkpoints[idx];
            let selected = self.selected_checkpoint_id.as_deref() == Some(cp.id.as_str());
            let card_bg = if selected {
                Color32::from_rgba_unmultiplied(234, 88, 12, 35)
            } else if self.dark_mode {
                Color32::from_rgb(20, 27, 38)
            } else {
                Color32::from_rgb(241, 245, 249)
            };

            egui::Frame::NONE
                .fill(card_bg)
                .stroke(Stroke::new(
                    1.0_f32,
                    if selected {
                        Color32::from_rgb(249, 115, 22)
                    } else {
                        Color32::from_rgb(51, 65, 85)
                    },
                ))
                .corner_radius(CornerRadius::same(6))
                .inner_margin(egui::Margin::same(7))
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        let badge = egui::Frame::NONE
                            .fill(cp.kind.color())
                            .corner_radius(CornerRadius::same(4))
                            .inner_margin(egui::Margin::symmetric(5, 2));
                        badge.show(ui, |ui| {
                            ui.label(
                                RichText::new(cp.kind.badge())
                                    .strong()
                                    .size(10.5)
                                    .color(Color32::WHITE),
                            );
                        });
                        if ui
                            .selectable_label(selected, RichText::new(&cp.name).strong())
                            .clicked()
                        {
                            pending_center = Some((cp.id.clone(), cp.lat, cp.lon));
                        }
                    });
                    let pass_str = match cp.pass_number {
                        Some(p) if p > 1 => format!(" · Pass {p}"),
                        _ => String::new(),
                    };
                    let meta = match (cp.route_km, cp.ele) {
                        (Some(km), Some(ele)) => {
                            format!("{} · KM {:.2}{} · {:.0} m", cp.kind.label(), km, pass_str, ele)
                        }
                        (Some(km), None) => format!("{} · KM {:.2}{}", cp.kind.label(), km, pass_str),
                        (None, Some(ele)) => format!("{} · Off-line · {:.0} m", cp.kind.label(), ele),
                        (None, None) => format!("{} · Off-line", cp.kind.label()),
                    };
                    ui.label(RichText::new(meta).size(11.0));

                    ui.horizontal(|ui| {
                        if ui.small_button("Rename").clicked() {
                            pending_rename = Some(cp.id.clone());
                        }
                        if ui.small_button("Move").clicked() {
                            pending_move = Some(cp.id.clone());
                        }
                        if ui
                            .small_button(
                                RichText::new("Delete").color(Color32::from_rgb(248, 113, 113)),
                            )
                            .clicked()
                        {
                            pending_delete = Some(cp.id.clone());
                        }
                    });
                });
            ui.add_space(4.0);
        }

        if let Some((id, lat, lon)) = pending_center {
            self.selected_checkpoint_id = Some(id);
            self.map.camera.center_lat = lat;
            self.map.camera.center_lon = lon;
        }
        if let Some(id) = pending_rename {
            self.open_rename_dialog(&id);
        }
        if let Some(id) = pending_move {
            self.selected_checkpoint_id = Some(id.clone());
            self.moving_checkpoint_id = Some(id);
            self.tool = ToolMode::MoveCheckpoint;
            self.set_status("Click the new map spot to move checkpoint (Esc to cancel).", false);
        }
        if let Some(id) = pending_delete {
            self.delete_checkpoint(&id);
        }
    }

    fn show_intel_tab(&mut self, ui: &mut egui::Ui, stats: &crate::model::RouteStats) {
        let hydration_count = self
            .checkpoints
            .iter()
            .filter(|c| matches!(c.kind, CheckpointKind::AidStation | CheckpointKind::Water))
            .count();
        let medical_count = self
            .checkpoints
            .iter()
            .filter(|c| c.kind == CheckpointKind::Medical)
            .count();

        ui.label(RichText::new("Course Readiness").strong());
        ui.add_space(4.0);
        let avg_aid_gap = if hydration_count > 0 && stats.total_km > 0.1 {
            format!("{:.2} km avg spacing", stats.total_km / (hydration_count as f64 + 1.0))
        } else {
            "No hydration stations placed".to_string()
        };
        ui.label(format!("Hydration / Aid stations: {hydration_count} ({avg_aid_gap})"));
        ui.label(format!("Medical stations: {medical_count}"));
        ui.label(format!(
            "GPX Export Ready: {}",
            if self.points.len() >= 2 { "Yes" } else { "Needs 2+ points" }
        ));

        ui.add_space(10.0);
        ui.separator();
        ui.label(RichText::new("Active File").strong());
        match &self.current_file {
            Some(path) => ui.label(RichText::new(clean_display_path(path)).size(11.0)),
            None => ui.label("Unsaved route in memory"),
        };

        ui.add_space(10.0);
        ui.separator();
        ui.label(RichText::new("Offline Tile Cache").strong());
        ui.label(
            RichText::new(self.tiles.cache_dir().to_string_lossy().as_ref()).size(10.5),
        );
        ui.label(format!(
            "Session tiles loaded: {} · In-flight: {}",
            self.tiles.loaded_total,
            self.tiles.inflight_count()
        ));

        ui.add_space(10.0);
        ui.separator();
        ui.label(RichText::new("Recent Files").strong());
        if self.recent_files.is_empty() {
            ui.label("No recent files yet.");
        } else {
            let recents = self.recent_files.clone();
            for entry in recents {
                if ui
                    .button(format!("{} ({})", entry.name, entry.kind))
                    .on_hover_text(&entry.path)
                    .clicked()
                {
                    self.open_path(Path::new(&entry.path));
                }
            }
        }
    }

    fn show_rename_checkpoint_modal(&mut self, ctx: &egui::Context) {
        let Some(mut dialog) = self.rename_dialog.take() else {
            return;
        };

        let mut keep_open = true;
        let mut commit = false;
        let mut delete_it = false;

        egui::Window::new("Edit Checkpoint")
            .collapsible(false)
            .resizable(false)
            .anchor(egui::Align2::CENTER_CENTER, Vec2::ZERO)
            .show(ctx, |ui| {
                ui.set_min_width(310.0);
                ui.label("Checkpoint Name");
                let edit_resp = ui.add(
                    egui::TextEdit::singleline(&mut dialog.name).desired_width(f32::INFINITY),
                );
                if dialog.focus_requested {
                    edit_resp.request_focus();
                    dialog.focus_requested = false;
                }
                if edit_resp.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter)) {
                    commit = true;
                    keep_open = false;
                }

                ui.add_space(6.0);
                ui.label("Checkpoint Type");
                egui::ComboBox::from_id_salt("rename_cp_kind_combo")
                    .selected_text(dialog.kind.label())
                    .width(ui.available_width())
                    .show_ui(ui, |ui| {
                        for kind in CheckpointKind::ALL {
                            ui.selectable_value(&mut dialog.kind, kind, kind.label());
                        }
                    });

                let pass_candidates = self
                    .checkpoints
                    .iter()
                    .find(|c| c.id == dialog.checkpoint_id)
                    .map(|cp| snap_lat_lon_to_route_candidates(&self.points, cp.lat, cp.lon, 250.0))
                    .unwrap_or_default();
                if pass_candidates.len() > 1 {
                    ui.add_space(6.0);
                    ui.label("Route Pass (overlapping routes)");
                    let current_pass = dialog.pass_number.unwrap_or(1);
                    let current_label = pass_candidates
                        .iter()
                        .find(|c| c.pass_number == current_pass)
                        .map(|c| format!("{} · KM {:.2}", c.pass_label, c.route_km))
                        .unwrap_or_else(|| format!("Pass {current_pass}"));
                    egui::ComboBox::from_id_salt("rename_cp_pass_combo")
                        .selected_text(current_label)
                        .width(ui.available_width())
                        .show_ui(ui, |ui| {
                            for cand in &pass_candidates {
                                ui.selectable_value(
                                    &mut dialog.pass_number,
                                    Some(cand.pass_number),
                                    format!("{} · KM {:.2}", cand.pass_label, cand.route_km),
                                );
                            }
                        });
                }

                ui.add_space(6.0);
                ui.label("Notes (exported in GPX <desc>)");
                ui.add(
                    egui::TextEdit::multiline(&mut dialog.notes)
                        .desired_rows(2)
                        .desired_width(f32::INFINITY),
                );

                ui.add_space(10.0);
                ui.horizontal(|ui| {
                    if ui
                        .button(RichText::new("Delete").color(Color32::from_rgb(248, 113, 113)))
                        .clicked()
                    {
                        delete_it = true;
                        keep_open = false;
                    }
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if ui.button("Save").clicked() {
                            commit = true;
                            keep_open = false;
                        }
                        if ui.button("Cancel").clicked() {
                            keep_open = false;
                        }
                    });
                });
            });

        if delete_it {
            self.delete_checkpoint(&dialog.checkpoint_id);
        } else if commit {
            if let Some(idx) = self
                .checkpoints
                .iter()
                .position(|c| c.id == dialog.checkpoint_id)
            {
                let trimmed = dialog.name.trim();
                let next_name = if trimmed.is_empty() {
                    self.checkpoints[idx].name.clone()
                } else {
                    trimmed.to_string()
                };
                self.push_undo();
                self.checkpoints[idx].name = next_name.clone();
                self.checkpoints[idx].kind = dialog.kind;
                if let Some(pass) = dialog.pass_number {
                    self.checkpoints[idx].pass_number = Some(pass);
                }
                self.checkpoints[idx].notes = dialog.notes.trim().to_string();
                recalculate_checkpoint_km(&self.points, &mut self.checkpoints);
                self.set_status(format!("Updated checkpoint '{next_name}'."), false);
            }
        } else if keep_open {
            self.rename_dialog = Some(dialog);
        }
    }

    fn show_status_bar(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::bottom("native_status_bar")
            .exact_height(26.0)
            .show(ctx, |ui| {
                ui.horizontal_centered(|ui| {
                    if let Some(busy) = &self.routing.busy_label {
                        ui.spinner();
                        ui.label(RichText::new(busy).color(Color32::from_rgb(56, 189, 248)));
                    } else {
                        let color = if self.status_is_error {
                            Color32::from_rgb(248, 113, 113)
                        } else {
                            ui.visuals().text_color()
                        };
                        ui.label(RichText::new(&self.status_message).size(11.5).color(color));
                    }

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let tile_text = if self.tiles.inflight_count() > 0 {
                            format!("Loading {} tiles...", self.tiles.inflight_count())
                        } else if self.tiles.last_error.is_some() && self.tiles.loaded_total == 0 {
                            "Offline Grid".to_string()
                        } else {
                            format!("Zoom {:.1}", self.map.camera.zoom)
                        };
                        ui.label(RichText::new(tile_text).size(11.0));
                        ui.separator();
                        if let Some((lat, lon)) = self.map.hover_lat_lon {
                            ui.label(RichText::new(format!("{lat:.5}, {lon:.5}")).size(11.0));
                        }
                        ui.separator();
                        ui.label(
                            RichText::new(format!(
                                "Tool: {} ({})",
                                self.tool.label(),
                                self.tool.shortcut()
                            ))
                            .size(11.0),
                        );
                    });
                });
            });
    }
}

impl eframe::App for GpxStudioApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        // 1. Poll background map tiles and routing/elevation workers
        self.tiles.poll(ctx);
        self.poll_background_jobs();

        // 2. Sync native OS window title with dirty marker
        let desired_title = format!(
            "RacePulse GPX Studio - {}{}",
            self.route_name,
            if self.dirty { " *" } else { "" }
        );
        if desired_title != self.last_title {
            self.last_title = desired_title.clone();
            ctx.send_viewport_cmd(egui::ViewportCommand::Title(desired_title));
        }

        // 3. Keyboard shortcuts & drag-and-drop files
        self.handle_shortcuts_and_drops(ctx);

        let stats = compute_route_stats(&self.points);

        // 4. Native Menu Bar + Toolbar + Status Bar + Left Tool Dock + Right Inspector + Bottom Elevation
        self.show_menu_bar(ctx);
        self.show_top_toolbar(ctx, &stats);
        self.show_status_bar(ctx);
        self.show_left_tool_dock(ctx);
        self.show_right_inspector(ctx, &stats);

        if self.show_elevation {
            egui::TopBottomPanel::bottom("elevation_dock")
                .resizable(true)
                .default_height(140.0)
                .min_height(95.0)
                .max_height(260.0)
                .show(ctx, |ui| {
                    let elev_out = show_elevation_panel(
                        ui,
                        &self.points,
                        &self.checkpoints,
                        self.dark_mode,
                    );
                    self.scrub_point = elev_out.scrub_point;
                    self.scrub_label = elev_out.scrub_label;
                    if elev_out.request_fill_dem && self.points.len() >= 2 {
                        self.routing.request_fill_elevation(self.points.clone());
                    }
                });
        } else {
            self.scrub_point = None;
            self.scrub_label = None;
        }

        // 5. Central Interactive GPU Map Canvas
        egui::CentralPanel::default()
            .frame(egui::Frame::NONE)
            .show(ctx, |ui| {
                let params = MapRenderParams {
                    basemap: self.basemap,
                    tool: self.tool,
                    follow_roads: self.follow_roads,
                    eraser_radius_m: self.eraser_radius_m,
                    color_by_grade: self.color_by_grade,
                    show_checkpoint_labels: self.show_checkpoint_labels,
                    points: &self.points,
                    checkpoints: &self.checkpoints,
                    selected_checkpoint_id: self.selected_checkpoint_id.as_deref(),
                    moving_checkpoint_id: self.moving_checkpoint_id.as_deref(),
                    scrub_point: self.scrub_point.as_ref(),
                    scrub_label: self.scrub_label.as_deref(),
                };
                let actions = show_map_canvas(ui, &mut self.map, &mut self.tiles, &params);
                if self.pending_fit_on_first_frame && !self.points.is_empty() {
                    self.map.camera.fit_route(&self.points, self.map.last_rect);
                    self.pending_fit_on_first_frame = false;
                }
                self.handle_map_actions(actions);
            });

        // 6. Native Rename Checkpoint Modal Window
        self.show_rename_checkpoint_modal(ctx);

        // 7. Handle GPU framebuffer screenshot saves (manual File -> Save Map Snapshot or CLI --export-snapshot)
        let captured_image = ctx.input(|i| {
            i.events.iter().find_map(|event| {
                if let egui::Event::Screenshot { image, .. } = event {
                    Some(image.clone())
                } else {
                    None
                }
            })
        });
        if let Some(image) = captured_image {
            let target = self
                .pending_snapshot_path
                .take()
                .or_else(|| self.auto_snapshot_path.clone());
            let should_close = self.auto_snapshot_path.is_some() && self.auto_snapshot_requested;
            if let Some(path) = target {
                match save_color_image_png(&image, &path) {
                    Ok(()) => {
                        self.set_status(
                            format!("Saved PNG snapshot to {}.", clean_display_path(&path)),
                            false,
                        );
                    }
                    Err(err) => self.set_status(err, true),
                }
            }
            if should_close {
                ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            }
        }

        if let (Some(_), Some(started)) = (&self.auto_snapshot_path, self.auto_snapshot_started_at) {
            if !self.auto_snapshot_requested {
                let elapsed = started.elapsed();
                let tiles_settled = self.tiles.loaded_total > 0 && self.tiles.inflight_count() == 0;
                if (tiles_settled && elapsed >= std::time::Duration::from_millis(800))
                    || elapsed >= std::time::Duration::from_secs(7)
                {
                    self.auto_snapshot_requested = true;
                    ctx.send_viewport_cmd(egui::ViewportCommand::Screenshot(
                        egui::UserData::default(),
                    ));
                } else {
                    ctx.request_repaint_after(std::time::Duration::from_millis(120));
                }
            }
        }
    }
}

fn save_color_image_png(image: &egui::ColorImage, path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating snapshot directory: {e}"))?;
    }
    let width = image.width() as u32;
    let height = image.height() as u32;
    let mut raw = Vec::with_capacity(image.pixels.len() * 4);
    for px in &image.pixels {
        raw.extend_from_slice(&px.to_array());
    }
    let rgba = image::RgbaImage::from_raw(width, height, raw)
        .ok_or_else(|| "Failed building RGBA snapshot buffer.".to_string())?;
    rgba.save(path)
        .map_err(|e| format!("Failed saving PNG snapshot: {e}"))
}

fn apply_theme(ctx: &egui::Context, dark: bool) {
    let mut visuals = if dark {
        let mut v = egui::Visuals::dark();
        v.panel_fill = Color32::from_rgb(15, 20, 29);
        v.window_fill = Color32::from_rgb(18, 24, 34);
        v.extreme_bg_color = Color32::from_rgb(10, 14, 21);
        v.selection.bg_fill = Color32::from_rgb(234, 88, 12);
        v
    } else {
        let mut v = egui::Visuals::light();
        v.selection.bg_fill = Color32::from_rgb(234, 88, 12);
        v
    };
    visuals.window_corner_radius = CornerRadius::same(8);
    ctx.set_visuals(visuals);
}
