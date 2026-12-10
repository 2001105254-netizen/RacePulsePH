use crate::geo::{
    clamp_lat, cumulative_distances_m, haversine_meters, lat_lon_to_world_px, meters_per_pixel,
    project_screen_point_to_route_candidates, route_bounds, snap_lat_lon_to_route_candidates,
    world_px_to_lat_lon, wrap_lon, RouteHit, TILE_SIZE,
};
use crate::model::{BasemapStyle, Checkpoint, CheckpointKind, RoutePoint, ToolMode};
use crate::tiles::{TileKey, TileManager};
use egui::{Align2, Color32, CornerRadius, FontId, Pos2, Rect, Sense, Stroke, StrokeKind, Vec2};

#[derive(Debug, Clone)]
pub struct MapCamera {
    pub center_lat: f64,
    pub center_lon: f64,
    pub zoom: f64,
}

impl Default for MapCamera {
    fn default() -> Self {
        // Baguio City, Philippines default starting center
        Self {
            center_lat: 16.4023,
            center_lon: 120.5960,
            zoom: 14.0,
        }
    }
}

impl MapCamera {
    pub fn lat_lon_to_screen(&self, lat: f64, lon: f64, rect: Rect) -> Pos2 {
        let (cx, cy) = lat_lon_to_world_px(self.center_lat, self.center_lon, self.zoom);
        let (px, py) = lat_lon_to_world_px(lat, lon, self.zoom);
        let center = rect.center();
        Pos2::new(
            center.x + (px - cx) as f32,
            center.y + (py - cy) as f32,
        )
    }

    pub fn screen_to_lat_lon(&self, pos: Pos2, rect: Rect) -> (f64, f64) {
        let (cx, cy) = lat_lon_to_world_px(self.center_lat, self.center_lon, self.zoom);
        let center = rect.center();
        let wx = cx + (pos.x - center.x) as f64;
        let wy = cy + (pos.y - center.y) as f64;
        world_px_to_lat_lon(wx, wy, self.zoom)
    }

    pub fn pan_by_screen_delta(&mut self, delta: Vec2) {
        let (cx, cy) = lat_lon_to_world_px(self.center_lat, self.center_lon, self.zoom);
        let (lat, lon) = world_px_to_lat_lon(cx - delta.x as f64, cy - delta.y as f64, self.zoom);
        self.center_lat = clamp_lat(lat);
        self.center_lon = wrap_lon(lon);
    }

    pub fn zoom_at_screen_pos(&mut self, factor_delta: f64, anchor: Pos2, rect: Rect, max_z: f64) {
        let (before_lat, before_lon) = self.screen_to_lat_lon(anchor, rect);
        self.zoom = (self.zoom + factor_delta).clamp(3.0, max_z);
        let (after_wx, after_wy) = lat_lon_to_world_px(before_lat, before_lon, self.zoom);
        let center = rect.center();
        let new_cx = after_wx - (anchor.x - center.x) as f64;
        let new_cy = after_wy - (anchor.y - center.y) as f64;
        let (lat, lon) = world_px_to_lat_lon(new_cx, new_cy, self.zoom);
        self.center_lat = clamp_lat(lat);
        self.center_lon = wrap_lon(lon);
    }

    pub fn fit_route(&mut self, points: &[RoutePoint], rect: Rect) {
        let Some((min_lat, max_lat, min_lon, max_lon)) = route_bounds(points) else {
            return;
        };
        self.center_lat = (min_lat + max_lat) * 0.5;
        self.center_lon = (min_lon + max_lon) * 0.5;

        let span_lat = (max_lat - min_lat).abs();
        let span_lon = (max_lon - min_lon).abs();
        if span_lat < 1e-6 && span_lon < 1e-6 {
            self.zoom = 15.5;
            return;
        }

        let target_w = (rect.width() as f64 * 0.78).max(160.0);
        let target_h = (rect.height() as f64 * 0.72).max(160.0);

        for z_step in (30..=180).rev() {
            let z = z_step as f64 / 10.0;
            let (x0, y0) = lat_lon_to_world_px(max_lat, min_lon, z);
            let (x1, y1) = lat_lon_to_world_px(min_lat, max_lon, z);
            if (x1 - x0).abs() <= target_w && (y1 - y0).abs() <= target_h {
                self.zoom = z.clamp(4.0, 17.5);
                return;
            }
        }
        self.zoom = 12.0;
    }
}

#[derive(Debug, Clone)]
pub struct RouteLineMenuState {
    pub screen_pos: Pos2,
    pub hits: Vec<RouteHit>,
    pub selected_hit_index: usize,
}

#[derive(Debug, Clone)]
pub enum PassPickerMode {
    AddCheckpoint {
        kind: CheckpointKind,
        open_rename: bool,
    },
    MoveCheckpoint {
        checkpoint_id: String,
    },
}

#[derive(Debug, Clone)]
pub struct PassPickerMenuState {
    pub screen_pos: Pos2,
    pub hits: Vec<RouteHit>,
    pub hovered_hit_index: usize,
    pub mode: PassPickerMode,
}

#[derive(Debug, Clone)]
pub struct CheckpointMenuState {
    pub screen_pos: Pos2,
    pub checkpoint_id: String,
}

#[derive(Debug, Clone)]
pub enum MapAction {
    DrawClick { lat: f64, lon: f64 },
    PaintPoint { lat: f64, lon: f64, start_stroke: bool },
    EraseAt { lat: f64, lon: f64, start_stroke: bool },
    InsertVertex { segment_index: usize, lat: f64, lon: f64, ele: Option<f64> },
    MoveVertex { index: usize, lat: f64, lon: f64, start_drag: bool },
    DeleteVertex { index: usize },
    AddCheckpoint {
        lat: f64,
        lon: f64,
        kind: CheckpointKind,
        open_rename: bool,
        pass_number: Option<u32>,
        route_km: Option<f64>,
    },
    SelectCheckpoint { id: Option<String> },
    MoveCheckpointTo {
        id: String,
        lat: f64,
        lon: f64,
        pass_number: Option<u32>,
        route_km: Option<f64>,
    },
    ChangeCheckpointPass {
        id: String,
        pass_number: u32,
        route_km: f64,
        lat: f64,
        lon: f64,
    },
    OpenRenameCheckpoint { id: String },
    ChangeCheckpointKind { id: String, kind: CheckpointKind },
    StartMoveCheckpoint { id: String },
    DeleteCheckpoint { id: String },
    CenterOn { lat: f64, lon: f64 },
    FitRoute,
}

pub struct MapCanvasState {
    pub camera: MapCamera,
    pub route_line_menu: Option<RouteLineMenuState>,
    pub pass_picker_menu: Option<PassPickerMenuState>,
    pub checkpoint_menu: Option<CheckpointMenuState>,
    pub dragging_vertex: Option<usize>,
    pub hover_lat_lon: Option<(f64, f64)>,
    pub last_rect: Rect,
    painting_active: bool,
    erasing_active: bool,
    vertex_drag_started: bool,
}

impl Default for MapCanvasState {
    fn default() -> Self {
        Self {
            camera: MapCamera::default(),
            route_line_menu: None,
            pass_picker_menu: None,
            checkpoint_menu: None,
            dragging_vertex: None,
            hover_lat_lon: None,
            last_rect: Rect::from_min_size(Pos2::ZERO, Vec2::new(1000.0, 700.0)),
            painting_active: false,
            erasing_active: false,
            vertex_drag_started: false,
        }
    }
}

pub struct MapRenderParams<'a> {
    pub basemap: BasemapStyle,
    pub tool: ToolMode,
    pub follow_roads: bool,
    pub eraser_radius_m: f64,
    pub color_by_grade: bool,
    pub show_checkpoint_labels: bool,
    pub points: &'a [RoutePoint],
    pub checkpoints: &'a [Checkpoint],
    pub selected_checkpoint_id: Option<&'a str>,
    pub moving_checkpoint_id: Option<&'a str>,
    pub scrub_point: Option<&'a RoutePoint>,
    pub scrub_label: Option<&'a str>,
}

pub fn show_map_canvas(
    ui: &mut egui::Ui,
    state: &mut MapCanvasState,
    tiles: &mut TileManager,
    params: &MapRenderParams<'_>,
) -> Vec<MapAction> {
    let mut actions = Vec::new();
    let available = ui.available_size();
    let (rect, response) = ui.allocate_exact_size(available, Sense::click_and_drag());
    state.last_rect = rect;

    let painter = ui.painter_at(rect);

    // 1. Background fill
    let bg_color = if params.basemap.is_dark() {
        Color32::from_rgb(13, 17, 23)
    } else {
        Color32::from_rgb(236, 240, 245)
    };
    painter.rect_filled(rect, CornerRadius::ZERO, bg_color);

    // 2. Render Slippy Map Tiles (with smooth parent fallback + offline grid)
    draw_slippy_tiles(&painter, rect, &state.camera, params.basemap, tiles);

    // 3. Project route points and cumulative distances
    let screen_pts: Vec<Pos2> = params
        .points
        .iter()
        .map(|pt| state.camera.lat_lon_to_screen(pt.lat, pt.lon, rect))
        .collect();
    let cum_m = cumulative_distances_m(params.points);

    // 4. Draw route polyline + directional chevrons + Start/Finish gates
    draw_route_overlay(
        &painter,
        rect,
        params.points,
        &screen_pts,
        params.color_by_grade,
        params.basemap.is_dark(),
    );

    // 5. In EditVertices mode, draw midpoint ghost handles and vertex squares
    if params.tool == ToolMode::EditVertices && screen_pts.len() >= 2 {
        draw_vertex_handles(&painter, rect, &screen_pts, state.dragging_vertex);
    }

    // 6. Draw checkpoints (keeping isolated markers exact and gently separating co-located Pass 1/Pass 2 pins)
    let raw_cp_positions: Vec<(String, Pos2)> = params
        .checkpoints
        .iter()
        .map(|cp| (cp.id.clone(), state.camera.lat_lon_to_screen(cp.lat, cp.lon, rect)))
        .collect();
    let cp_screen_positions = separate_colocated_checkpoint_positions(params.checkpoints, &raw_cp_positions);

    draw_checkpoints(
        &painter,
        rect,
        params.checkpoints,
        &cp_screen_positions,
        params.selected_checkpoint_id,
        params.moving_checkpoint_id,
        params.show_checkpoint_labels,
        response.hover_pos(),
        params.basemap.is_dark(),
    );

    // 6b. Highlight selected overlapping route pass with a directional arrow on the map
    if let Some(menu) = &state.route_line_menu {
        if let Some(hit) = menu.hits.get(menu.selected_hit_index).or_else(|| menu.hits.first()) {
            let pos = state.camera.lat_lon_to_screen(hit.lat, hit.lon, rect);
            draw_pass_direction_beacon(&painter, pos, hit);
        }
    } else if let Some(picker) = &state.pass_picker_menu {
        if let Some(hit) = picker.hits.get(picker.hovered_hit_index).or_else(|| picker.hits.first()) {
            let pos = state.camera.lat_lon_to_screen(hit.lat, hit.lon, rect);
            draw_pass_direction_beacon(&painter, pos, hit);
        }
    }

    // 7. Draw elevation profile scrub beacon on map
    if let Some(scrub) = params.scrub_point {
        let pos = state.camera.lat_lon_to_screen(scrub.lat, scrub.lon, rect);
        if rect.contains(pos) {
            painter.circle_filled(pos, 10.0, Color32::from_rgba_unmultiplied(56, 189, 248, 70));
            painter.circle_filled(pos, 5.5, Color32::from_rgb(56, 189, 248));
            painter.circle_stroke(pos, 5.5, Stroke::new(2.0_f32, Color32::WHITE));
            if let Some(label) = params.scrub_label {
                draw_pill_label(&painter, pos + Vec2::new(0.0, -20.0), label, Color32::from_rgb(15, 23, 42), Color32::WHITE);
            }
        }
    }

    // 8. Handle pointer interactions (hover, zoom, pan, tools, clicks, context menus)
    let pointer_in_popup = is_pointer_inside_any_popup(ui.ctx(), state);

    if let Some(hover) = response.hover_pos() {
        state.hover_lat_lon = Some(state.camera.screen_to_lat_lon(hover, rect));
    }

    // Zoom with scroll wheel (centered on cursor)
    if response.hovered() && !pointer_in_popup {
        let scroll_y = ui.input(|i| i.smooth_scroll_delta.y);
        if scroll_y.abs() > 0.5 {
            if let Some(hover) = response.hover_pos() {
                let delta_z = (scroll_y as f64) * 0.0065;
                state.camera.zoom_at_screen_pos(
                    delta_z,
                    hover,
                    rect,
                    params.basemap.max_zoom() as f64,
                );
                state.route_line_menu = None;
                state.pass_picker_menu = None;
                state.checkpoint_menu = None;
            }
        }
    }

    // Pan with Middle Mouse always, or Left Drag in Select / AddCheckpoint / MoveCheckpoint
    let middle_drag = response.dragged_by(egui::PointerButton::Middle);
    let left_pan_allowed = matches!(
        params.tool,
        ToolMode::Select | ToolMode::Draw | ToolMode::AddCheckpoint | ToolMode::MoveCheckpoint
    ) && !pointer_in_popup;

    if middle_drag || (left_pan_allowed && response.dragged_by(egui::PointerButton::Primary)) {
        state.camera.pan_by_screen_delta(response.drag_delta());
        if response.drag_delta().length_sq() > 1.0 {
            state.route_line_menu = None;
            state.pass_picker_menu = None;
            state.checkpoint_menu = None;
        }
    }

    // Tool-specific live cursor previews
    if let Some(hover) = response.hover_pos() {
        if !pointer_in_popup {
            match params.tool {
                ToolMode::Draw => {
                    if let Some(last_screen) = screen_pts.last().copied() {
                        let (h_lat, h_lon) = state.camera.screen_to_lat_lon(hover, rect);
                        let last_pt = params.points.last().unwrap();
                        let leg_m = haversine_meters(last_pt.lat, last_pt.lon, h_lat, h_lon);
                        let color = if params.follow_roads {
                            Color32::from_rgb(56, 189, 248)
                        } else {
                            Color32::from_rgb(249, 115, 22)
                        };
                        painter.line_segment([last_screen, hover], Stroke::new(2.0_f32, color));
                        painter.circle_filled(hover, 4.5, color);
                        let label = if params.follow_roads {
                            format!("Road +{:.2} km", leg_m / 1000.0)
                        } else {
                            format!("+{:.2} km", leg_m / 1000.0)
                        };
                        draw_pill_label(
                            &painter,
                            hover + Vec2::new(0.0, -18.0),
                            &label,
                            Color32::from_rgb(15, 23, 42),
                            Color32::WHITE,
                        );
                    }
                }
                ToolMode::Erase => {
                    let mpp = meters_per_pixel(state.camera.center_lat, state.camera.zoom);
                    let radius_px = ((params.eraser_radius_m / mpp) as f32).clamp(8.0, 220.0);
                    painter.circle_filled(
                        hover,
                        radius_px,
                        Color32::from_rgba_unmultiplied(239, 68, 68, 38),
                    );
                    painter.circle_stroke(
                        hover,
                        radius_px,
                        Stroke::new(1.8_f32, Color32::from_rgb(248, 113, 113)),
                    );
                    draw_pill_label(
                        &painter,
                        hover + Vec2::new(0.0, -radius_px - 14.0),
                        &format!("Erase {:.0} m", params.eraser_radius_m),
                        Color32::from_rgb(127, 29, 29),
                        Color32::WHITE,
                    );
                }
                ToolMode::MoveCheckpoint => {
                    if let Some(move_id) = params.moving_checkpoint_id {
                        if let Some((_, orig_pos)) =
                            cp_screen_positions.iter().find(|(id, _)| id == move_id)
                        {
                            painter.line_segment(
                                [*orig_pos, hover],
                                Stroke::new(2.0_f32, Color32::from_rgb(250, 204, 21)),
                            );
                        }
                        painter.circle_stroke(
                            hover,
                            11.0,
                            Stroke::new(2.2_f32, Color32::from_rgb(250, 204, 21)),
                        );
                        let hover_hits = project_screen_point_to_route_candidates(
                            params.points,
                            &screen_pts,
                            &cum_m,
                            hover,
                            24.0,
                        );
                        let move_hint = if hover_hits.len() > 1 {
                            format!(
                                "Overlapping route ({} passes) · Click to choose pass",
                                hover_hits.len()
                            )
                        } else {
                            "Click new spot · Esc to cancel".to_string()
                        };
                        draw_pill_label(
                            &painter,
                            hover + Vec2::new(0.0, -22.0),
                            &move_hint,
                            Color32::from_rgb(15, 23, 42),
                            Color32::from_rgb(253, 224, 71),
                        );
                    }
                }
                ToolMode::AddCheckpoint => {
                    painter.circle_stroke(hover, 10.0, Stroke::new(2.0_f32, Color32::from_rgb(59, 130, 246)));
                    painter.circle_filled(hover, 3.0, Color32::from_rgb(59, 130, 246));
                    let hover_hits = project_screen_point_to_route_candidates(
                        params.points,
                        &screen_pts,
                        &cum_m,
                        hover,
                        36.0,
                    );
                    if hover_hits.len() > 1 {
                        draw_pill_label(
                            &painter,
                            hover + Vec2::new(0.0, -22.0),
                            &format!(
                                "Overlapping route ({} passes) · Click to choose",
                                hover_hits.len()
                            ),
                            Color32::from_rgb(15, 23, 42),
                            Color32::from_rgb(56, 189, 248),
                        );
                    } else if let Some(hit) = hover_hits.first() {
                        draw_pill_label(
                            &painter,
                            hover + Vec2::new(0.0, -22.0),
                            &format!("Drop at KM {:.2}", hit.route_km),
                            Color32::from_rgb(15, 23, 42),
                            Color32::WHITE,
                        );
                    }
                }
                _ => {}
            }
        }
    }

    // Freehand Paint dragging
    if params.tool == ToolMode::Paint && !pointer_in_popup {
        if response.drag_started_by(egui::PointerButton::Primary) {
            state.painting_active = true;
            if let Some(pos) = response.interact_pointer_pos() {
                let (lat, lon) = state.camera.screen_to_lat_lon(pos, rect);
                actions.push(MapAction::PaintPoint {
                    lat,
                    lon,
                    start_stroke: true,
                });
            }
        } else if state.painting_active && response.dragged_by(egui::PointerButton::Primary) {
            if let Some(pos) = response.interact_pointer_pos() {
                let (lat, lon) = state.camera.screen_to_lat_lon(pos, rect);
                actions.push(MapAction::PaintPoint {
                    lat,
                    lon,
                    start_stroke: false,
                });
            }
        } else if response.drag_stopped() {
            state.painting_active = false;
        }
    } else {
        state.painting_active = false;
    }

    // Eraser Brush click or drag (pointer passthrough over markers!)
    if params.tool == ToolMode::Erase && !pointer_in_popup {
        if response.clicked_by(egui::PointerButton::Primary) {
            if let Some(pos) = response.interact_pointer_pos() {
                let (lat, lon) = state.camera.screen_to_lat_lon(pos, rect);
                actions.push(MapAction::EraseAt {
                    lat,
                    lon,
                    start_stroke: true,
                });
            }
        } else if response.drag_started_by(egui::PointerButton::Primary) {
            state.erasing_active = true;
            if let Some(pos) = response.interact_pointer_pos() {
                let (lat, lon) = state.camera.screen_to_lat_lon(pos, rect);
                actions.push(MapAction::EraseAt {
                    lat,
                    lon,
                    start_stroke: true,
                });
            }
        } else if state.erasing_active && response.dragged_by(egui::PointerButton::Primary) {
            if let Some(pos) = response.interact_pointer_pos() {
                let (lat, lon) = state.camera.screen_to_lat_lon(pos, rect);
                actions.push(MapAction::EraseAt {
                    lat,
                    lon,
                    start_stroke: false,
                });
            }
        } else if response.drag_stopped() {
            state.erasing_active = false;
        }
    } else {
        state.erasing_active = false;
    }

    // Edit Vertices dragging & insertion
    if params.tool == ToolMode::EditVertices && !pointer_in_popup {
        if response.drag_started_by(egui::PointerButton::Primary) {
            if let Some(pos) = response.interact_pointer_pos() {
                state.dragging_vertex = find_nearest_vertex(&screen_pts, pos, 14.0);
                state.vertex_drag_started = state.dragging_vertex.is_some();
            }
        }
        if let Some(v_idx) = state.dragging_vertex {
            if response.dragged_by(egui::PointerButton::Primary) {
                if let Some(pos) = response.interact_pointer_pos() {
                    let (lat, lon) = state.camera.screen_to_lat_lon(pos, rect);
                    actions.push(MapAction::MoveVertex {
                        index: v_idx,
                        lat,
                        lon,
                        start_drag: state.vertex_drag_started,
                    });
                    state.vertex_drag_started = false;
                }
            } else if response.drag_stopped() {
                state.dragging_vertex = None;
                state.vertex_drag_started = false;
            }
        } else if response.dragged_by(egui::PointerButton::Primary) {
            // Pan when dragging empty canvas in EditVertices mode
            state.camera.pan_by_screen_delta(response.drag_delta());
        }

        if response.clicked_by(egui::PointerButton::Primary) {
            if let Some(pos) = response.interact_pointer_pos() {
                if let Some((seg_idx, lat, lon, ele)) =
                    find_nearest_midpoint(params.points, &screen_pts, pos, 12.0)
                {
                    actions.push(MapAction::InsertVertex {
                        segment_index: seg_idx,
                        lat,
                        lon,
                        ele,
                    });
                }
            }
        }
    } else {
        state.dragging_vertex = None;
    }

    // Right-click handling: Checkpoint context menu (or delete vertex in EditVertices mode)
    if response.clicked_by(egui::PointerButton::Secondary) && !pointer_in_popup {
        if let Some(click_pos) = response.interact_pointer_pos() {
            state.route_line_menu = None;
            state.pass_picker_menu = None;
            if let Some(cp_id) = find_nearest_checkpoint(&cp_screen_positions, click_pos, 18.0) {
                actions.push(MapAction::SelectCheckpoint {
                    id: Some(cp_id.clone()),
                });
                state.checkpoint_menu = Some(CheckpointMenuState {
                    screen_pos: click_pos,
                    checkpoint_id: cp_id,
                });
            } else if params.tool == ToolMode::EditVertices {
                if let Some(v_idx) = find_nearest_vertex(&screen_pts, click_pos, 14.0) {
                    actions.push(MapAction::DeleteVertex { index: v_idx });
                }
            } else {
                state.checkpoint_menu = None;
            }
        }
    }

    // Primary click handling by active tool
    if response.clicked_by(egui::PointerButton::Primary) && !pointer_in_popup {
        if let Some(click_pos) = response.interact_pointer_pos() {
            state.checkpoint_menu = None;
            state.route_line_menu = None;
            state.pass_picker_menu = None;

            match params.tool {
                ToolMode::Draw => {
                    let (lat, lon) = state.camera.screen_to_lat_lon(click_pos, rect);
                    actions.push(MapAction::DrawClick { lat, lon });
                }
                ToolMode::AddCheckpoint => {
                    // Snap to route if within 36px; prompt when routes collide/overlap
                    let hits = project_screen_point_to_route_candidates(
                        params.points,
                        &screen_pts,
                        &cum_m,
                        click_pos,
                        36.0,
                    );
                    if hits.len() > 1 {
                        state.pass_picker_menu = Some(PassPickerMenuState {
                            screen_pos: click_pos,
                            hits,
                            hovered_hit_index: 0,
                            mode: PassPickerMode::AddCheckpoint {
                                kind: CheckpointKind::Checkpoint,
                                open_rename: true,
                            },
                        });
                    } else if let Some(hit) = hits.first() {
                        actions.push(MapAction::AddCheckpoint {
                            lat: hit.lat,
                            lon: hit.lon,
                            kind: CheckpointKind::Checkpoint,
                            open_rename: true,
                            pass_number: Some(hit.pass_number),
                            route_km: Some(hit.route_km),
                        });
                    } else {
                        let (lat, lon) = state.camera.screen_to_lat_lon(click_pos, rect);
                        actions.push(MapAction::AddCheckpoint {
                            lat,
                            lon,
                            kind: CheckpointKind::Checkpoint,
                            open_rename: true,
                            pass_number: None,
                            route_km: None,
                        });
                    }
                }
                ToolMode::MoveCheckpoint => {
                    if let Some(move_id) = params.moving_checkpoint_id {
                        let hits = project_screen_point_to_route_candidates(
                            params.points,
                            &screen_pts,
                            &cum_m,
                            click_pos,
                            24.0,
                        );
                        if hits.len() > 1 {
                            state.pass_picker_menu = Some(PassPickerMenuState {
                                screen_pos: click_pos,
                                hits,
                                hovered_hit_index: 0,
                                mode: PassPickerMode::MoveCheckpoint {
                                    checkpoint_id: move_id.to_string(),
                                },
                            });
                        } else if let Some(hit) = hits.first() {
                            actions.push(MapAction::MoveCheckpointTo {
                                id: move_id.to_string(),
                                lat: hit.lat,
                                lon: hit.lon,
                                pass_number: Some(hit.pass_number),
                                route_km: Some(hit.route_km),
                            });
                        } else {
                            let (lat, lon) = state.camera.screen_to_lat_lon(click_pos, rect);
                            actions.push(MapAction::MoveCheckpointTo {
                                id: move_id.to_string(),
                                lat,
                                lon,
                                pass_number: None,
                                route_km: None,
                            });
                        }
                    }
                }
                ToolMode::Select => {
                    // 1. Check checkpoint hit first
                    if let Some(cp_id) =
                        find_nearest_checkpoint(&cp_screen_positions, click_pos, 18.0)
                    {
                        actions.push(MapAction::SelectCheckpoint { id: Some(cp_id) });
                    } else {
                        let hits = project_screen_point_to_route_candidates(
                            params.points,
                            &screen_pts,
                            &cum_m,
                            click_pos,
                            14.0,
                        );
                        if !hits.is_empty() {
                            // 2. Clicked directly on the route line -> open anchored Route Line Action Menu
                            state.route_line_menu = Some(RouteLineMenuState {
                                screen_pos: click_pos,
                                hits,
                                selected_hit_index: 0,
                            });
                        } else {
                            actions.push(MapAction::SelectCheckpoint { id: None });
                        }
                    }
                }
                ToolMode::Paint | ToolMode::Erase | ToolMode::EditVertices => {}
            }
        }
    }

    // 9. Floating HUD Controls (top-right zoom / fit buttons + bottom-left scale bar & attribution)
    draw_map_hud_overlays(ui, &painter, rect, state, params.basemap, &mut actions);

    // 10. Floating Route Line Action Menu (click on route line)
    draw_route_line_popup(ui.ctx(), rect, state, &mut actions);

    // 10b. Floating Overlapping Route Pass Picker (Add / Move Checkpoint on colliding routes)
    draw_pass_picker_popup(ui.ctx(), rect, state, &mut actions);

    // 11. Floating Checkpoint Right-Click Context Menu
    draw_checkpoint_context_popup(
        ui.ctx(),
        rect,
        state,
        params.points,
        params.checkpoints,
        &mut actions,
    );

    actions
}

fn draw_slippy_tiles(
    painter: &egui::Painter,
    rect: Rect,
    camera: &MapCamera,
    basemap: BasemapStyle,
    tiles: &mut TileManager,
) {
    let tile_z = (camera.zoom.round() as i32).clamp(2, basemap.max_zoom() as i32) as u8;
    let world_scale = 2.0_f64.powf(camera.zoom - tile_z as f64);
    let tile_screen_size = (TILE_SIZE * world_scale) as f32;
    let max_tile_index = 1u32 << tile_z;

    let (cx_tile, cy_tile) = lat_lon_to_world_px(camera.center_lat, camera.center_lon, tile_z as f64);
    let center = rect.center();

    let min_tx = ((cx_tile - (rect.width() as f64 / 2.0) / world_scale) / TILE_SIZE).floor() as i64;
    let max_tx = ((cx_tile + (rect.width() as f64 / 2.0) / world_scale) / TILE_SIZE).floor() as i64;
    let min_ty = ((cy_tile - (rect.height() as f64 / 2.0) / world_scale) / TILE_SIZE).floor() as i64;
    let max_ty = ((cy_tile + (rect.height() as f64 / 2.0) / world_scale) / TILE_SIZE).floor() as i64;

    let grid_stroke = if basemap.is_dark() {
        Stroke::new(1.0_f32, Color32::from_rgb(30, 41, 59))
    } else {
        Stroke::new(1.0_f32, Color32::from_rgb(203, 213, 225))
    };

    for ty in min_ty..=max_ty {
        if ty < 0 || ty >= max_tile_index as i64 {
            continue;
        }
        for tx in min_tx..=max_tx {
            let wrapped_x = tx.rem_euclid(max_tile_index as i64) as u32;
            let sx = center.x + ((tx as f64 * TILE_SIZE - cx_tile) * world_scale) as f32;
            let sy = center.y + ((ty as f64 * TILE_SIZE - cy_tile) * world_scale) as f32;
            let tile_rect = Rect::from_min_size(
                Pos2::new(sx, sy),
                Vec2::splat(tile_screen_size + 0.6),
            );

            let key = TileKey {
                style: basemap,
                z: tile_z,
                x: wrapped_x,
                y: ty as u32,
            };

            if let Some(handle) = tiles.get_or_request(key) {
                painter.image(
                    handle.id(),
                    tile_rect,
                    Rect::from_min_max(Pos2::ZERO, Pos2::new(1.0, 1.0)),
                    Color32::WHITE,
                );
            } else if let Some((parent_handle, uv)) = tiles.find_parent_fallback(key) {
                painter.image(parent_handle.id(), tile_rect, uv, Color32::WHITE);
            } else {
                // Clean offline grid placeholder
                painter.rect_stroke(tile_rect, CornerRadius::ZERO, grid_stroke, StrokeKind::Inside);
            }
        }
    }
}

fn draw_route_overlay(
    painter: &egui::Painter,
    rect: Rect,
    points: &[RoutePoint],
    screen_pts: &[Pos2],
    color_by_grade: bool,
    is_dark: bool,
) {
    if screen_pts.is_empty() {
        return;
    }

    if screen_pts.len() >= 2 {
        let casing_color = if is_dark {
            Color32::from_rgba_unmultiplied(9, 13, 20, 220)
        } else {
            Color32::from_rgba_unmultiplied(255, 255, 255, 225)
        };

        // 1. Casing outline
        for i in 0..(screen_pts.len() - 1) {
            let a = screen_pts[i];
            let b = screen_pts[i + 1];
            if !segment_intersects_rect(a, b, rect) {
                continue;
            }
            painter.line_segment([a, b], Stroke::new(7.0_f32, casing_color));
        }

        // 2. Route core line (either vibrant RacePulse orange or elevation-grade color)
        for i in 0..(screen_pts.len() - 1) {
            let a = screen_pts[i];
            let b = screen_pts[i + 1];
            if !segment_intersects_rect(a, b, rect) {
                continue;
            }
            let seg_color = if color_by_grade {
                segment_grade_color(&points[i], &points[i + 1])
            } else {
                Color32::from_rgb(249, 115, 22)
            };
            painter.line_segment([a, b], Stroke::new(4.0_f32, seg_color));
        }

        // 3. Directional chevron ticks spaced every ~85 screen px
        let mut accum_px = 45.0f32;
        for i in 0..(screen_pts.len() - 1) {
            let a = screen_pts[i];
            let b = screen_pts[i + 1];
            let seg = b - a;
            let len = seg.length();
            if len < 1.0 {
                continue;
            }
            let dir = seg / len;
            let perp = Vec2::new(-dir.y, dir.x);
            let mut cursor = accum_px;
            while cursor < len {
                let tip = a + dir * cursor;
                if rect.contains(tip) {
                    let left = tip - dir * 5.0 + perp * 4.0;
                    let right = tip - dir * 5.0 - perp * 4.0;
                    painter.line_segment([left, tip], Stroke::new(1.8_f32, Color32::WHITE));
                    painter.line_segment([right, tip], Stroke::new(1.8_f32, Color32::WHITE));
                }
                cursor += 88.0;
            }
            accum_px = cursor - len;
        }
    }

    // 4. Start (S) and Finish (F) badges
    if let Some(&start_pos) = screen_pts.first() {
        if rect.expand(24.0).contains(start_pos) {
            draw_gate_marker(painter, start_pos, "S", Color32::from_rgb(22, 163, 74));
        }
    }
    if screen_pts.len() >= 2 {
        if let Some(&end_pos) = screen_pts.last() {
            if rect.expand(24.0).contains(end_pos) {
                draw_gate_marker(painter, end_pos, "F", Color32::from_rgb(220, 38, 38));
            }
        }
    }
}

fn draw_gate_marker(painter: &egui::Painter, pos: Pos2, label: &str, fill: Color32) {
    painter.circle_filled(
        pos + Vec2::new(0.0, 2.0),
        12.5,
        Color32::from_rgba_unmultiplied(0, 0, 0, 100),
    );
    painter.circle_filled(pos, 11.5, fill);
    painter.circle_stroke(pos, 11.5, Stroke::new(2.2_f32, Color32::WHITE));
    painter.text(
        pos,
        Align2::CENTER_CENTER,
        label,
        FontId::proportional(12.0),
        Color32::WHITE,
    );
}

fn draw_vertex_handles(
    painter: &egui::Painter,
    rect: Rect,
    screen_pts: &[Pos2],
    dragging: Option<usize>,
) {
    // Midpoint ghost handles
    for i in 0..(screen_pts.len() - 1) {
        let mid = screen_pts[i].lerp(screen_pts[i + 1], 0.5);
        if rect.contains(mid) && screen_pts[i].distance(screen_pts[i + 1]) >= 22.0 {
            painter.circle_filled(mid, 4.0, Color32::from_rgba_unmultiplied(255, 255, 255, 190));
            painter.circle_stroke(mid, 4.0, Stroke::new(1.2_f32, Color32::from_rgb(15, 23, 42)));
        }
    }
    // Real vertex handles (cap draw count for ultra-dense GPX)
    let step = (screen_pts.len() / 400).max(1);
    for (idx, &pos) in screen_pts.iter().enumerate().step_by(step) {
        if !rect.contains(pos) {
            continue;
        }
        let is_drag = dragging == Some(idx);
        let half = if is_drag { 6.0 } else { 4.5 };
        let box_rect = Rect::from_center_size(pos, Vec2::splat(half * 2.0));
        let fill = if is_drag {
            Color32::from_rgb(250, 204, 21)
        } else {
            Color32::WHITE
        };
        painter.rect_filled(box_rect, CornerRadius::same(2), fill);
        painter.rect_stroke(
            box_rect,
            CornerRadius::same(2),
            Stroke::new(1.6_f32, Color32::from_rgb(15, 23, 42)),
            StrokeKind::Inside,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_checkpoints(
    painter: &egui::Painter,
    rect: Rect,
    checkpoints: &[Checkpoint],
    screen_positions: &[(String, Pos2)],
    selected_id: Option<&str>,
    moving_id: Option<&str>,
    show_all_labels: bool,
    hover_pos: Option<Pos2>,
    is_dark: bool,
) {
    for (cp, (_, pos)) in checkpoints.iter().zip(screen_positions.iter()) {
        if !rect.expand(30.0).contains(*pos) {
            continue;
        }
        let is_selected = selected_id == Some(cp.id.as_str());
        let is_moving = moving_id == Some(cp.id.as_str());
        let is_hovered = hover_pos.map(|h| h.distance(*pos) <= 18.0).unwrap_or(false);
        let radius = if cp.kind == CheckpointKind::SplitKm {
            8.5
        } else {
            10.5
        };

        if is_selected || is_moving {
            let halo = if is_moving {
                Color32::from_rgba_unmultiplied(250, 204, 21, 95)
            } else {
                Color32::from_rgba_unmultiplied(56, 189, 248, 95)
            };
            painter.circle_filled(*pos, radius + 6.0, halo);
        }

        painter.circle_filled(
            *pos + Vec2::new(0.0, 2.0),
            radius,
            Color32::from_rgba_unmultiplied(0, 0, 0, 95),
        );
        painter.circle_filled(*pos, radius, cp.kind.color());
        painter.circle_stroke(
            *pos,
            radius,
            Stroke::new(if is_selected { 2.4_f32 } else { 1.8_f32 }, Color32::WHITE),
        );
        let badge_text = match cp.pass_number {
            Some(p) if p > 1 && cp.kind != CheckpointKind::SplitKm => {
                format!("{}{}", cp.kind.badge(), p)
            }
            _ => cp.kind.badge().to_string(),
        };
        painter.text(
            *pos,
            Align2::CENTER_CENTER,
            badge_text,
            FontId::proportional(if cp.kind == CheckpointKind::SplitKm { 9.5 } else { 10.0 }),
            Color32::WHITE,
        );

        let show_label = is_hovered
            || is_selected
            || (show_all_labels && cp.kind != CheckpointKind::SplitKm);
        if show_label {
            let pass_suffix = match cp.pass_number {
                Some(p) if p > 1 => format!(" · P{p}"),
                _ => String::new(),
            };
            let text = match cp.route_km {
                Some(km) => format!("{} · {:.2} km{}", cp.name, km, pass_suffix),
                None => cp.name.clone(),
            };
            let bg = if is_dark {
                Color32::from_rgba_unmultiplied(15, 23, 42, 230)
            } else {
                Color32::from_rgba_unmultiplied(255, 255, 255, 238)
            };
            let fg = if is_dark {
                Color32::from_rgb(241, 245, 249)
            } else {
                Color32::from_rgb(15, 23, 42)
            };
            draw_pill_label(painter, *pos + Vec2::new(0.0, -radius - 13.0), &text, bg, fg);
        }
    }
}

fn draw_map_hud_overlays(
    ui: &mut egui::Ui,
    painter: &egui::Painter,
    rect: Rect,
    state: &mut MapCanvasState,
    basemap: BasemapStyle,
    actions: &mut Vec<MapAction>,
) {
    // Top-right native map zoom/fit toolbar overlay
    let hud_pos = Pos2::new(rect.right() - 48.0, rect.top() + 12.0);
    egui::Area::new(egui::Id::new("map_zoom_hud"))
        .fixed_pos(hud_pos)
        .order(egui::Order::Middle)
        .show(ui.ctx(), |ui| {
            egui::Frame::NONE
                .fill(Color32::from_rgba_unmultiplied(15, 23, 42, 220))
                .stroke(Stroke::new(1.0_f32, Color32::from_rgb(51, 65, 85)))
                .corner_radius(CornerRadius::same(8))
                .inner_margin(egui::Margin::same(4))
                .show(ui, |ui| {
                    ui.set_width(30.0);
                    ui.vertical_centered(|ui| {
                        let btn = |ui: &mut egui::Ui, label: &str, tip: &str| {
                            ui.add_sized(
                                [28.0, 28.0],
                                egui::Button::new(egui::RichText::new(label).strong().size(14.0)),
                            )
                            .on_hover_text(tip)
                        };
                        if btn(ui, "+", "Zoom in").clicked() {
                            state.camera.zoom =
                                (state.camera.zoom + 1.0).min(basemap.max_zoom() as f64);
                        }
                        if btn(ui, "-", "Zoom out").clicked() {
                            state.camera.zoom = (state.camera.zoom - 1.0).max(3.0);
                        }
                        ui.separator();
                        if btn(ui, "[ ]", "Fit entire route in view").clicked() {
                            actions.push(MapAction::FitRoute);
                        }
                    });
                });
        });

    // Bottom-left metric scale bar
    let mpp = meters_per_pixel(state.camera.center_lat, state.camera.zoom);
    let target_m = mpp * 105.0;
    let nice_m = pick_nice_scale_meters(target_m);
    let bar_px = (nice_m / mpp) as f32;
    let bar_origin = Pos2::new(rect.left() + 14.0, rect.bottom() - 18.0);
    let bar_bg = Rect::from_min_size(
        Pos2::new(bar_origin.x - 6.0, bar_origin.y - 18.0),
        Vec2::new(bar_px + 12.0, 24.0),
    );
    painter.rect_filled(
        bar_bg,
        CornerRadius::same(5),
        Color32::from_rgba_unmultiplied(15, 23, 42, 195),
    );
    painter.line_segment(
        [bar_origin, bar_origin + Vec2::new(bar_px, 0.0)],
        Stroke::new(2.2_f32, Color32::WHITE),
    );
    painter.line_segment(
        [bar_origin + Vec2::new(0.0, -5.0), bar_origin],
        Stroke::new(2.0_f32, Color32::WHITE),
    );
    painter.line_segment(
        [bar_origin + Vec2::new(bar_px, -5.0), bar_origin + Vec2::new(bar_px, 0.0)],
        Stroke::new(2.0_f32, Color32::WHITE),
    );
    let scale_label = if nice_m >= 1000.0 {
        format!("{:.0} km", nice_m / 1000.0)
    } else {
        format!("{:.0} m", nice_m)
    };
    painter.text(
        bar_origin + Vec2::new(bar_px * 0.5, -9.0),
        Align2::CENTER_CENTER,
        scale_label,
        FontId::proportional(11.0),
        Color32::WHITE,
    );

    // Bottom-right tile attribution pill
    let attr_pos = Pos2::new(rect.right() - 10.0, rect.bottom() - 12.0);
    let galley = painter.layout_no_wrap(
        basemap.attribution().to_string(),
        FontId::proportional(10.5),
        Color32::from_rgb(203, 213, 225),
    );
    let pill = Rect::from_min_size(
        Pos2::new(attr_pos.x - galley.size().x - 10.0, attr_pos.y - galley.size().y - 4.0),
        galley.size() + Vec2::new(10.0, 6.0),
    );
    painter.rect_filled(
        pill,
        CornerRadius::same(4),
        Color32::from_rgba_unmultiplied(15, 23, 42, 185),
    );
    painter.galley(pill.min + Vec2::new(5.0, 3.0), galley, Color32::WHITE);
}

fn draw_route_line_popup(
    ctx: &egui::Context,
    map_rect: Rect,
    state: &mut MapCanvasState,
    actions: &mut Vec<MapAction>,
) {
    let Some(mut menu) = state.route_line_menu.clone() else {
        return;
    };
    if menu.hits.is_empty() {
        state.route_line_menu = None;
        return;
    }
    if menu.selected_hit_index >= menu.hits.len() {
        menu.selected_hit_index = 0;
    }
    let has_overlap = menu.hits.len() > 1;
    let active_hit = menu.hits[menu.selected_hit_index].clone();

    let popup_w = 256.0;
    let popup_h = if has_overlap {
        230.0 + (menu.hits.len() as f32 * 28.0)
    } else {
        204.0
    };
    let clamped_x = menu
        .screen_pos
        .x
        .clamp(map_rect.left() + 8.0, (map_rect.right() - popup_w - 8.0).max(map_rect.left() + 8.0));
    let clamped_y = menu
        .screen_pos
        .y
        .clamp(map_rect.top() + 8.0, (map_rect.bottom() - popup_h - 8.0).max(map_rect.top() + 8.0));

    let mut close = false;
    let mut next_selected = menu.selected_hit_index;
    egui::Area::new(egui::Id::new("route_line_action_popup"))
        .fixed_pos(Pos2::new(clamped_x, clamped_y))
        .order(egui::Order::Foreground)
        .show(ctx, |ui| {
            egui::Frame::popup(ui.style())
                .fill(Color32::from_rgb(18, 24, 34))
                .stroke(Stroke::new(1.0_f32, Color32::from_rgb(71, 85, 105)))
                .corner_radius(CornerRadius::same(8))
                .inner_margin(egui::Margin::same(8))
                .show(ui, |ui| {
                    ui.set_width(popup_w - 16.0);
                    ui.horizontal(|ui| {
                        let header = if has_overlap {
                            format!(
                                "KM {:.2} · {}",
                                active_hit.route_km, active_hit.pass_label
                            )
                        } else {
                            format!("Route · KM {:.2}", active_hit.route_km)
                        };
                        ui.label(
                            egui::RichText::new(header)
                                .strong()
                                .color(Color32::from_rgb(249, 115, 22)),
                        );
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if ui.small_button("X").clicked() {
                                close = true;
                            }
                        });
                    });

                    if has_overlap {
                        ui.add_space(4.0);
                        ui.label(
                            egui::RichText::new("Overlapping route · Choose pass:")
                                .size(11.0)
                                .color(Color32::from_rgb(56, 189, 248)),
                        );
                        ui.add_space(2.0);
                        for (idx, cand) in menu.hits.iter().enumerate() {
                            let selected = idx == next_selected;
                            let btn_text = format!(
                                "{} · KM {:.2}",
                                cand.pass_label, cand.route_km
                            );
                            let btn = egui::Button::new(
                                egui::RichText::new(btn_text)
                                    .size(11.5)
                                    .strong()
                                    .color(if selected {
                                        Color32::WHITE
                                    } else {
                                        Color32::from_rgb(203, 213, 225)
                                    }),
                            )
                            .fill(if selected {
                                Color32::from_rgb(2, 132, 199)
                            } else {
                                Color32::from_rgb(30, 41, 59)
                            });
                            let resp = ui.add_sized([ui.available_width(), 24.0], btn);
                            if resp.clicked() {
                                next_selected = idx;
                            }
                        }
                    }

                    ui.separator();

                    if ui
                        .add_sized(
                            [ui.available_width(), 26.0],
                            egui::Button::new("+ Add Checkpoint Here..."),
                        )
                        .clicked()
                    {
                        actions.push(MapAction::AddCheckpoint {
                            lat: active_hit.lat,
                            lon: active_hit.lon,
                            kind: CheckpointKind::Checkpoint,
                            open_rename: true,
                            pass_number: Some(active_hit.pass_number),
                            route_km: Some(active_hit.route_km),
                        });
                        close = true;
                    }

                    ui.add_space(4.0);
                    ui.label(
                        egui::RichText::new("Quick Drop Waypoint")
                            .size(11.0)
                            .color(Color32::from_rgb(148, 163, 184)),
                    );
                    ui.horizontal_wrapped(|ui| {
                        for kind in [
                            CheckpointKind::AidStation,
                            CheckpointKind::Water,
                            CheckpointKind::Medical,
                            CheckpointKind::Timing,
                            CheckpointKind::Hazard,
                            CheckpointKind::Landmark,
                        ] {
                            let btn = egui::Button::new(
                                egui::RichText::new(kind.label()).size(11.5).color(Color32::WHITE),
                            )
                            .fill(kind.color().linear_multiply(0.8));
                            if ui.add(btn).clicked() {
                                actions.push(MapAction::AddCheckpoint {
                                    lat: active_hit.lat,
                                    lon: active_hit.lon,
                                    kind,
                                    open_rename: false,
                                    pass_number: Some(active_hit.pass_number),
                                    route_km: Some(active_hit.route_km),
                                });
                                close = true;
                            }
                        }
                    });

                    ui.separator();
                    if ui
                        .add_sized([ui.available_width(), 24.0], egui::Button::new("Insert Vertex Here"))
                        .clicked()
                    {
                        actions.push(MapAction::InsertVertex {
                            segment_index: active_hit.segment_index,
                            lat: active_hit.lat,
                            lon: active_hit.lon,
                            ele: active_hit.ele,
                        });
                        close = true;
                    }
                    if ui
                        .add_sized(
                            [ui.available_width(), 24.0],
                            egui::Button::new(
                                egui::RichText::new("Erase Route Here")
                                    .color(Color32::from_rgb(248, 113, 113)),
                            ),
                        )
                        .clicked()
                    {
                        actions.push(MapAction::EraseAt {
                            lat: active_hit.lat,
                            lon: active_hit.lon,
                            start_stroke: true,
                        });
                        close = true;
                    }
                });
        });

    if close {
        state.route_line_menu = None;
    } else if let Some(ref mut current) = state.route_line_menu {
        current.selected_hit_index = next_selected;
    }
}

fn draw_pass_picker_popup(
    ctx: &egui::Context,
    map_rect: Rect,
    state: &mut MapCanvasState,
    actions: &mut Vec<MapAction>,
) {
    let Some(picker) = state.pass_picker_menu.clone() else {
        return;
    };
    if picker.hits.is_empty() {
        state.pass_picker_menu = None;
        return;
    }
    let popup_w = 256.0;
    let popup_h = 84.0 + (picker.hits.len() as f32 * 30.0);
    let clamped_x = picker
        .screen_pos
        .x
        .clamp(map_rect.left() + 8.0, (map_rect.right() - popup_w - 8.0).max(map_rect.left() + 8.0));
    let clamped_y = picker
        .screen_pos
        .y
        .clamp(map_rect.top() + 8.0, (map_rect.bottom() - popup_h - 8.0).max(map_rect.top() + 8.0));

    let mut close = false;
    let mut next_hover = picker.hovered_hit_index;
    egui::Area::new(egui::Id::new("route_pass_picker_popup"))
        .fixed_pos(Pos2::new(clamped_x, clamped_y))
        .order(egui::Order::Foreground)
        .show(ctx, |ui| {
            egui::Frame::popup(ui.style())
                .fill(Color32::from_rgb(18, 24, 34))
                .stroke(Stroke::new(1.2_f32, Color32::from_rgb(56, 189, 248)))
                .corner_radius(CornerRadius::same(8))
                .inner_margin(egui::Margin::same(8))
                .show(ui, |ui| {
                    ui.set_width(popup_w - 16.0);
                    ui.horizontal(|ui| {
                        let title = match &picker.mode {
                            PassPickerMode::AddCheckpoint { .. } => "Place Checkpoint On...",
                            PassPickerMode::MoveCheckpoint { .. } => "Move Checkpoint To...",
                        };
                        ui.label(
                            egui::RichText::new(title)
                                .strong()
                                .color(Color32::from_rgb(56, 189, 248)),
                        );
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if ui.small_button("X").clicked() {
                                close = true;
                            }
                        });
                    });
                    ui.label(
                        egui::RichText::new("Routes overlap here. Pick which pass:")
                            .size(11.0)
                            .color(Color32::from_rgb(148, 163, 184)),
                    );
                    ui.add_space(4.0);

                    for (idx, hit) in picker.hits.iter().enumerate() {
                        let btn = egui::Button::new(
                            egui::RichText::new(format!(
                                "{} · KM {:.2}",
                                hit.pass_label, hit.route_km
                            ))
                            .strong()
                            .size(12.0)
                            .color(Color32::WHITE),
                        )
                        .fill(if idx == next_hover {
                            Color32::from_rgb(2, 132, 199)
                        } else {
                            Color32::from_rgb(30, 41, 59)
                        });
                        let resp = ui.add_sized([ui.available_width(), 26.0], btn);
                        if resp.hovered() {
                            next_hover = idx;
                        }
                        if resp.clicked() {
                            match &picker.mode {
                                PassPickerMode::AddCheckpoint { kind, open_rename } => {
                                    actions.push(MapAction::AddCheckpoint {
                                        lat: hit.lat,
                                        lon: hit.lon,
                                        kind: *kind,
                                        open_rename: *open_rename,
                                        pass_number: Some(hit.pass_number),
                                        route_km: Some(hit.route_km),
                                    });
                                }
                                PassPickerMode::MoveCheckpoint { checkpoint_id } => {
                                    actions.push(MapAction::MoveCheckpointTo {
                                        id: checkpoint_id.clone(),
                                        lat: hit.lat,
                                        lon: hit.lon,
                                        pass_number: Some(hit.pass_number),
                                        route_km: Some(hit.route_km),
                                    });
                                }
                            }
                            close = true;
                        }
                    }
                });
        });

    if close {
        state.pass_picker_menu = None;
    } else if let Some(ref mut current) = state.pass_picker_menu {
        current.hovered_hit_index = next_hover;
    }
}

fn draw_checkpoint_context_popup(
    ctx: &egui::Context,
    map_rect: Rect,
    state: &mut MapCanvasState,
    points: &[RoutePoint],
    checkpoints: &[Checkpoint],
    actions: &mut Vec<MapAction>,
) {
    let Some(menu) = state.checkpoint_menu.clone() else {
        return;
    };
    let Some(cp) = checkpoints.iter().find(|c| c.id == menu.checkpoint_id) else {
        state.checkpoint_menu = None;
        return;
    };
    let pass_candidates = snap_lat_lon_to_route_candidates(points, cp.lat, cp.lon, 250.0);
    let has_multi_pass = pass_candidates.len() > 1;

    let popup_w = 244.0;
    let popup_h = if has_multi_pass {
        236.0 + (pass_candidates.len() as f32 * 26.0)
    } else {
        214.0
    };
    let clamped_x = menu
        .screen_pos
        .x
        .clamp(map_rect.left() + 8.0, (map_rect.right() - popup_w - 8.0).max(map_rect.left() + 8.0));
    let clamped_y = menu
        .screen_pos
        .y
        .clamp(map_rect.top() + 8.0, (map_rect.bottom() - popup_h - 8.0).max(map_rect.top() + 8.0));

    let mut close = false;
    egui::Area::new(egui::Id::new("checkpoint_context_popup"))
        .fixed_pos(Pos2::new(clamped_x, clamped_y))
        .order(egui::Order::Foreground)
        .show(ctx, |ui| {
            egui::Frame::popup(ui.style())
                .fill(Color32::from_rgb(18, 24, 34))
                .stroke(Stroke::new(1.0_f32, Color32::from_rgb(71, 85, 105)))
                .corner_radius(CornerRadius::same(8))
                .inner_margin(egui::Margin::same(8))
                .show(ui, |ui| {
                    ui.set_width(popup_w - 16.0);
                    ui.horizontal(|ui| {
                        ui.label(egui::RichText::new(&cp.name).strong().color(Color32::WHITE));
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            if ui.small_button("X").clicked() {
                                close = true;
                            }
                        });
                    });
                    let pass_str = match cp.pass_number {
                        Some(p) if p > 1 => format!(" · Pass {p}"),
                        _ => String::new(),
                    };
                    let subtitle = match cp.route_km {
                        Some(km) => format!("{} · KM {:.2}{}", cp.kind.label(), km, pass_str),
                        None => cp.kind.label().to_string(),
                    };
                    ui.label(
                        egui::RichText::new(subtitle)
                            .size(11.0)
                            .color(Color32::from_rgb(148, 163, 184)),
                    );

                    if has_multi_pass {
                        ui.add_space(4.0);
                        ui.label(
                            egui::RichText::new("Route Pass (overlapping routes)")
                                .size(10.5)
                                .color(Color32::from_rgb(56, 189, 248)),
                        );
                        for cand in &pass_candidates {
                            let is_current = cp.pass_number.unwrap_or(1) == cand.pass_number;
                            let btn = egui::Button::new(
                                egui::RichText::new(format!(
                                    "{} · KM {:.2}",
                                    cand.pass_label, cand.route_km
                                ))
                                .size(11.0)
                                .color(Color32::WHITE),
                            )
                            .fill(if is_current {
                                Color32::from_rgb(2, 132, 199)
                            } else {
                                Color32::from_rgb(30, 41, 59)
                            });
                            if ui.add_sized([ui.available_width(), 22.0], btn).clicked() {
                                actions.push(MapAction::ChangeCheckpointPass {
                                    id: cp.id.clone(),
                                    pass_number: cand.pass_number,
                                    route_km: cand.route_km,
                                    lat: cand.lat,
                                    lon: cand.lon,
                                });
                                close = true;
                            }
                        }
                    }

                    ui.separator();

                    if ui
                        .add_sized(
                            [ui.available_width(), 26.0],
                            egui::Button::new("Edit Checkpoint Name..."),
                        )
                        .clicked()
                    {
                        actions.push(MapAction::OpenRenameCheckpoint { id: cp.id.clone() });
                        close = true;
                    }
                    if ui
                        .add_sized([ui.available_width(), 26.0], egui::Button::new("Move Checkpoint"))
                        .clicked()
                    {
                        actions.push(MapAction::StartMoveCheckpoint { id: cp.id.clone() });
                        close = true;
                    }
                    if ui
                        .add_sized([ui.available_width(), 24.0], egui::Button::new("Center Map Here"))
                        .clicked()
                    {
                        actions.push(MapAction::CenterOn {
                            lat: cp.lat,
                            lon: cp.lon,
                        });
                        close = true;
                    }

                    ui.add_space(4.0);
                    ui.label(
                        egui::RichText::new("Switch Type")
                            .size(10.5)
                            .color(Color32::from_rgb(148, 163, 184)),
                    );
                    ui.horizontal_wrapped(|ui| {
                        for kind in [
                            CheckpointKind::Checkpoint,
                            CheckpointKind::AidStation,
                            CheckpointKind::Water,
                            CheckpointKind::Medical,
                            CheckpointKind::Timing,
                            CheckpointKind::Hazard,
                            CheckpointKind::Landmark,
                        ] {
                            let selected = cp.kind == kind;
                            let btn = egui::Button::new(
                                egui::RichText::new(kind.badge()).size(11.0).color(Color32::WHITE),
                            )
                            .fill(if selected {
                                kind.color()
                            } else {
                                Color32::from_rgb(30, 41, 59)
                            });
                            if ui.add(btn).on_hover_text(kind.label()).clicked() {
                                actions.push(MapAction::ChangeCheckpointKind {
                                    id: cp.id.clone(),
                                    kind,
                                });
                                close = true;
                            }
                        }
                    });

                    ui.separator();
                    if ui
                        .add_sized(
                            [ui.available_width(), 26.0],
                            egui::Button::new(
                                egui::RichText::new("Delete Checkpoint")
                                    .strong()
                                    .color(Color32::from_rgb(248, 113, 113)),
                            ),
                        )
                        .clicked()
                    {
                        actions.push(MapAction::DeleteCheckpoint { id: cp.id.clone() });
                        close = true;
                    }
                });
        });

    if close {
        state.checkpoint_menu = None;
    }
}

fn draw_pass_direction_beacon(painter: &egui::Painter, pos: Pos2, hit: &RouteHit) {
    painter.circle_filled(pos, 15.0, Color32::from_rgba_unmultiplied(14, 165, 233, 60));
    painter.circle_stroke(pos, 11.0, Stroke::new(2.2_f32, Color32::from_rgb(56, 189, 248)));

    let dir = Vec2::new(hit.dir_x, hit.dir_y);
    let len = dir.length();
    if len > 0.1 {
        let u = dir / len;
        let perp = Vec2::new(-u.y, u.x);
        let tip = pos + u * 22.0;
        let tail = pos - u * 6.0;
        let left = tip - u * 7.5 + perp * 5.5;
        let right = tip - u * 7.5 - perp * 5.5;
        let stroke = Stroke::new(2.8_f32, Color32::from_rgb(14, 165, 233));
        painter.line_segment([tail, tip], Stroke::new(4.8_f32, Color32::WHITE));
        painter.line_segment([tail, tip], stroke);
        painter.line_segment([left, tip], Stroke::new(4.2_f32, Color32::WHITE));
        painter.line_segment([right, tip], Stroke::new(4.2_f32, Color32::WHITE));
        painter.line_segment([left, tip], stroke);
        painter.line_segment([right, tip], stroke);
    }
}

fn separate_colocated_checkpoint_positions(
    checkpoints: &[Checkpoint],
    raw: &[(String, Pos2)],
) -> Vec<(String, Pos2)> {
    let mut out = raw.to_vec();
    let mut visited = vec![false; raw.len()];

    for i in 0..raw.len() {
        if visited[i] {
            continue;
        }
        let mut group = vec![i];
        visited[i] = true;
        for j in (i + 1)..raw.len() {
            if !visited[j] && raw[i].1.distance(raw[j].1) < 10.0 {
                group.push(j);
                visited[j] = true;
            }
        }
        if group.len() <= 1 {
            continue;
        }
        group.sort_by(|&a, &b| {
            let ka = checkpoints[a].route_km.unwrap_or(f64::INFINITY);
            let kb = checkpoints[b].route_km.unwrap_or(f64::INFINITY);
            ka.total_cmp(&kb)
                .then_with(|| checkpoints[a].pass_number.cmp(&checkpoints[b].pass_number))
        });
        let step_px = 14.0_f32;
        let mid = (group.len() as f32 - 1.0) * 0.5;
        for (slot, &idx) in group.iter().enumerate() {
            let dx = ((slot as f32) - mid) * step_px;
            out[idx].1.x += dx.clamp(-28.0, 28.0);
        }
    }
    out
}

fn is_pointer_inside_any_popup(ctx: &egui::Context, state: &MapCanvasState) -> bool {
    let Some(pos) = ctx.pointer_hover_pos() else {
        return false;
    };
    if let Some(layer_id) = ctx.layer_id_at(pos) {
        if layer_id.order == egui::Order::Foreground
            || layer_id.order == egui::Order::Middle
            || layer_id.order == egui::Order::Tooltip
        {
            if state.route_line_menu.is_some()
                || state.pass_picker_menu.is_some()
                || state.checkpoint_menu.is_some()
                || layer_id.id == egui::Id::new("map_zoom_hud")
            {
                return true;
            }
        }
    }
    false
}

fn draw_pill_label(
    painter: &egui::Painter,
    center: Pos2,
    text: &str,
    bg: Color32,
    fg: Color32,
) {
    let galley = painter.layout_no_wrap(text.to_string(), FontId::proportional(11.5), fg);
    let pad = Vec2::new(7.0, 3.0);
    let rect = Rect::from_center_size(center, galley.size() + pad * 2.0);
    painter.rect_filled(rect, CornerRadius::same(5), bg);
    painter.rect_stroke(
        rect,
        CornerRadius::same(5),
        Stroke::new(1.0_f32, Color32::from_rgba_unmultiplied(148, 163, 184, 90)),
        StrokeKind::Inside,
    );
    painter.galley(rect.min + pad, galley, fg);
}

fn segment_intersects_rect(a: Pos2, b: Pos2, rect: Rect) -> bool {
    let seg_rect = Rect::from_two_pos(a, b);
    seg_rect.intersects(rect.expand(12.0))
}

fn segment_grade_color(a: &RoutePoint, b: &RoutePoint) -> Color32 {
    let seg_m = haversine_meters(a.lat, a.lon, b.lat, b.lon);
    if seg_m < 3.0 {
        return Color32::from_rgb(249, 115, 22);
    }
    match (a.ele, b.ele) {
        (Some(ea), Some(eb)) => {
            let grade = ((eb - ea) / seg_m) * 100.0;
            if grade >= 10.0 {
                Color32::from_rgb(239, 68, 68)
            } else if grade >= 5.0 {
                Color32::from_rgb(249, 115, 22)
            } else if grade >= 2.0 {
                Color32::from_rgb(250, 204, 21)
            } else if grade <= -6.0 {
                Color32::from_rgb(56, 189, 248)
            } else {
                Color32::from_rgb(34, 197, 94)
            }
        }
        _ => Color32::from_rgb(249, 115, 22),
    }
}

fn find_nearest_checkpoint(
    positions: &[(String, Pos2)],
    cursor: Pos2,
    max_px: f32,
) -> Option<String> {
    positions
        .iter()
        .filter_map(|(id, pos)| {
            let d = cursor.distance(*pos);
            (d <= max_px).then_some((id, d))
        })
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(id, _)| id.clone())
}

fn find_nearest_vertex(screen_pts: &[Pos2], cursor: Pos2, max_px: f32) -> Option<usize> {
    screen_pts
        .iter()
        .enumerate()
        .filter_map(|(idx, pos)| {
            let d = cursor.distance(*pos);
            (d <= max_px).then_some((idx, d))
        })
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(idx, _)| idx)
}

fn find_nearest_midpoint(
    points: &[RoutePoint],
    screen_pts: &[Pos2],
    cursor: Pos2,
    max_px: f32,
) -> Option<(usize, f64, f64, Option<f64>)> {
    if points.len() < 2 {
        return None;
    }
    let mut best: Option<(usize, f32)> = None;
    for i in 0..(screen_pts.len() - 1) {
        let mid = screen_pts[i].lerp(screen_pts[i + 1], 0.5);
        let d = cursor.distance(mid);
        if d <= max_px && best.map(|b| d < b.1).unwrap_or(true) {
            best = Some((i, d));
        }
    }
    let (idx, _) = best?;
    let a = &points[idx];
    let b = &points[idx + 1];
    let ele = match (a.ele, b.ele) {
        (Some(ea), Some(eb)) => Some((ea + eb) * 0.5),
        (Some(ea), None) => Some(ea),
        (None, Some(eb)) => Some(eb),
        (None, None) => None,
    };
    Some((idx, (a.lat + b.lat) * 0.5, (a.lon + b.lon) * 0.5, ele))
}

fn pick_nice_scale_meters(target_m: f64) -> f64 {
    const STEPS: [f64; 14] = [
        10.0, 20.0, 50.0, 100.0, 200.0, 500.0, 1_000.0, 2_000.0, 5_000.0, 10_000.0, 20_000.0,
        50_000.0, 100_000.0, 200_000.0,
    ];
    for &step in &STEPS {
        if step >= target_m {
            return step;
        }
    }
    200_000.0
}
