use crate::geo::{cumulative_distances_m, point_at_distance_m};
use crate::model::{Checkpoint, RoutePoint};
use egui::{Align2, Color32, CornerRadius, FontId, Pos2, Rect, Sense, Shape, Stroke, StrokeKind, Vec2};

pub struct ElevationPanelOutput {
    pub scrub_point: Option<RoutePoint>,
    pub scrub_label: Option<String>,
    pub request_fill_dem: bool,
}

pub fn show_elevation_panel(
    ui: &mut egui::Ui,
    points: &[RoutePoint],
    checkpoints: &[Checkpoint],
    dark_mode: bool,
) -> ElevationPanelOutput {
    let mut output = ElevationPanelOutput {
        scrub_point: None,
        scrub_label: None,
        request_fill_dem: false,
    };

    let bg = if dark_mode {
        Color32::from_rgb(15, 20, 29)
    } else {
        Color32::from_rgb(248, 250, 252)
    };
    let grid = if dark_mode {
        Color32::from_rgb(35, 45, 62)
    } else {
        Color32::from_rgb(226, 232, 240)
    };
    let muted = if dark_mode {
        Color32::from_rgb(148, 163, 184)
    } else {
        Color32::from_rgb(71, 85, 105)
    };

    if points.len() < 2 {
        ui.horizontal_centered(|ui| {
            ui.label(
                egui::RichText::new(
                    "Elevation Profile: Draw at least 2 points or open a GPX file to inspect climb and grade.",
                )
                .color(muted),
            );
        });
        return output;
    }

    let cum_m = cumulative_distances_m(points);
    let total_m = *cum_m.last().unwrap_or(&0.0);
    let ele_samples: Vec<(f64, f64)> = points
        .iter()
        .zip(cum_m.iter())
        .filter_map(|(pt, &d)| pt.ele.filter(|e| e.is_finite()).map(|e| (d, e)))
        .collect();

    if ele_samples.len() < 2 || total_m <= 1.0 {
        ui.horizontal_centered(|ui| {
            ui.label(
                egui::RichText::new("No elevation tags in current route points yet.").color(muted),
            );
            if ui.button("Sample DEM Elevation").clicked() {
                output.request_fill_dem = true;
            }
        });
        return output;
    }

    let min_ele_raw = ele_samples
        .iter()
        .map(|(_, e)| *e)
        .fold(f64::INFINITY, f64::min);
    let max_ele_raw = ele_samples
        .iter()
        .map(|(_, e)| *e)
        .fold(f64::NEG_INFINITY, f64::max);
    let pad_m = ((max_ele_raw - min_ele_raw) * 0.14).max(12.0);
    let min_ele = min_ele_raw - pad_m;
    let max_ele = max_ele_raw + pad_m;
    let ele_span = (max_ele - min_ele).max(1.0);

    let desired = Vec2::new(ui.available_width(), ui.available_height().max(110.0));
    let (full_rect, response) = ui.allocate_exact_size(desired, Sense::hover());
    let painter = ui.painter_at(full_rect);

    painter.rect_filled(full_rect, CornerRadius::same(6), bg);
    painter.rect_stroke(
        full_rect,
        CornerRadius::same(6),
        Stroke::new(1.0_f32, grid),
        StrokeKind::Inside,
    );

    let chart_rect = Rect::from_min_max(
        Pos2::new(full_rect.left() + 52.0, full_rect.top() + 14.0),
        Pos2::new(full_rect.right() - 16.0, full_rect.bottom() - 22.0),
    );
    if chart_rect.width() < 40.0 || chart_rect.height() < 30.0 {
        return output;
    }

    // Horizontal elevation gridlines
    for step in 0..=2 {
        let frac = step as f32 / 2.0;
        let y = chart_rect.bottom() - frac * chart_rect.height();
        let ele_val = min_ele + (frac as f64) * ele_span;
        painter.line_segment(
            [Pos2::new(chart_rect.left(), y), Pos2::new(chart_rect.right(), y)],
            Stroke::new(1.0_f32, grid),
        );
        painter.text(
            Pos2::new(chart_rect.left() - 6.0, y),
            Align2::RIGHT_CENTER,
            format!("{:.0} m", ele_val),
            FontId::proportional(10.5),
            muted,
        );
    }

    // Vertical distance labels (5 ticks)
    for step in 0..=4 {
        let frac = step as f32 / 4.0;
        let x = chart_rect.left() + frac * chart_rect.width();
        let km_val = (total_m / 1000.0) * frac as f64;
        painter.text(
            Pos2::new(x, chart_rect.bottom() + 10.0),
            Align2::CENTER_CENTER,
            format!("{:.1} km", km_val),
            FontId::proportional(10.5),
            muted,
        );
    }

    // Sample up to 240 screen columns for smooth GPU rendering
    let cols = (chart_rect.width() as usize).clamp(32, 260);
    let mut curve_pts: Vec<Pos2> = Vec::with_capacity(cols + 1);
    for c in 0..=cols {
        let frac = c as f64 / cols as f64;
        let dist_m = frac * total_m;
        if let Some((pt, _)) = point_at_distance_m(points, &cum_m, dist_m) {
            if let Some(ele) = pt.ele.filter(|e| e.is_finite()) {
                let x = chart_rect.left() + (frac as f32) * chart_rect.width();
                let y_norm = ((ele - min_ele) / ele_span).clamp(0.0, 1.0) as f32;
                let y = chart_rect.bottom() - y_norm * chart_rect.height();
                curve_pts.push(Pos2::new(x, y));
            }
        }
    }

    if curve_pts.len() >= 2 {
        // Fill area under curve using vertical trapezoids (works cleanly for concave profiles!)
        let fill_color = Color32::from_rgba_unmultiplied(249, 115, 22, 42);
        for i in 0..(curve_pts.len() - 1) {
            let a = curve_pts[i];
            let b = curve_pts[i + 1];
            let poly = vec![
                Pos2::new(a.x, chart_rect.bottom()),
                a,
                b,
                Pos2::new(b.x, chart_rect.bottom()),
            ];
            painter.add(Shape::convex_polygon(poly, fill_color, Stroke::NONE));
        }

        // Crisp elevation stroke
        painter.add(Shape::line(
            curve_pts,
            Stroke::new(2.2_f32, Color32::from_rgb(249, 115, 22)),
        ));
    }

    // Checkpoint tick markers along profile
    for cp in checkpoints {
        let Some(km) = cp.route_km else {
            continue;
        };
        let frac = ((km * 1000.0) / total_m).clamp(0.0, 1.0) as f32;
        let x = chart_rect.left() + frac * chart_rect.width();
        painter.line_segment(
            [Pos2::new(x, chart_rect.top()), Pos2::new(x, chart_rect.bottom())],
            Stroke::new(1.0_f32, cp.kind.color().linear_multiply(0.65)),
        );
        painter.circle_filled(Pos2::new(x, chart_rect.top() + 3.0), 3.0, cp.kind.color());
    }

    // Hover scrubbing synced to Map Canvas
    if let Some(hover) = response.hover_pos() {
        if chart_rect.contains(hover) {
            let frac = ((hover.x - chart_rect.left()) / chart_rect.width()).clamp(0.0, 1.0) as f64;
            let dist_m = frac * total_m;
            if let Some((pt, grade_pct)) = point_at_distance_m(points, &cum_m, dist_m) {
                let x = chart_rect.left() + (frac as f32) * chart_rect.width();
                painter.line_segment(
                    [Pos2::new(x, chart_rect.top()), Pos2::new(x, chart_rect.bottom())],
                    Stroke::new(1.5_f32, Color32::from_rgb(56, 189, 248)),
                );
                let ele_str = match pt.ele {
                    Some(e) => {
                        let y_norm = ((e - min_ele) / ele_span).clamp(0.0, 1.0) as f32;
                        let y = chart_rect.bottom() - y_norm * chart_rect.height();
                        painter.circle_filled(Pos2::new(x, y), 4.5, Color32::from_rgb(56, 189, 248));
                        painter.circle_stroke(Pos2::new(x, y), 4.5, Stroke::new(1.5_f32, Color32::WHITE));
                        format!("{:.0} m · {:+.1}%", e, grade_pct)
                    }
                    None => "no ele".to_string(),
                };
                let readout = format!("KM {:.2} · {}", dist_m / 1000.0, ele_str);
                let label_x = x.clamp(chart_rect.left() + 72.0, chart_rect.right() - 72.0);
                let galley = painter.layout_no_wrap(
                    readout.clone(),
                    FontId::proportional(11.0),
                    Color32::WHITE,
                );
                let pill = Rect::from_center_size(
                    Pos2::new(label_x, chart_rect.top() + 12.0),
                    galley.size() + Vec2::new(12.0, 6.0),
                );
                painter.rect_filled(
                    pill,
                    CornerRadius::same(4),
                    Color32::from_rgba_unmultiplied(15, 23, 42, 235),
                );
                painter.galley(pill.min + Vec2::new(6.0, 3.0), galley, Color32::WHITE);

                output.scrub_point = Some(pt);
                output.scrub_label = Some(readout);
            }
        }
    }

    output
}
