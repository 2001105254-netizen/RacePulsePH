#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod elevation_panel;
mod geo;
mod gpx;
mod map_canvas;
mod model;
mod routing;
mod tiles;

use app::GpxStudioApp;
use std::path::PathBuf;

fn load_app_icon() -> Option<egui::IconData> {
    let bytes = include_bytes!("../assets/icon.png");
    let img = image::load_from_memory(bytes).ok()?.to_rgba8();
    let (width, height) = img.dimensions();
    Some(egui::IconData {
        rgba: img.into_raw(),
        width,
        height,
    })
}

fn main() -> eframe::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut startup_file: Option<PathBuf> = None;
    let mut auto_snapshot_path: Option<PathBuf> = None;

    let mut i = 0usize;
    while i < args.len() {
        if args[i] == "--export-snapshot" {
            if let Some(next) = args.get(i + 1) {
                auto_snapshot_path = Some(PathBuf::from(next));
                i += 2;
                continue;
            }
        } else if startup_file.is_none() && !args[i].starts_with("--") {
            startup_file = Some(PathBuf::from(&args[i]));
        }
        i += 1;
    }

    let mut viewport = egui::ViewportBuilder::default()
        .with_title("RacePulse GPX Studio")
        .with_inner_size([1440.0, 900.0])
        .with_min_inner_size([960.0, 620.0])
        .with_drag_and_drop(true);

    if let Some(icon) = load_app_icon() {
        viewport = viewport.with_icon(icon);
    }

    let options = eframe::NativeOptions {
        viewport,
        ..Default::default()
    };

    eframe::run_native(
        "RacePulse GPX Studio",
        options,
        Box::new(move |cc| Ok(Box::new(GpxStudioApp::new(cc, startup_file, auto_snapshot_path)))),
    )
}
