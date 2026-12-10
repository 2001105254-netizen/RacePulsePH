use crate::gpx::{app_data_dir, build_http_client};
use crate::model::BasemapStyle;
use egui::{ColorImage, Context, TextureHandle, TextureOptions};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const MAX_RAM_TEXTURES: usize = 420;
const WORKER_COUNT: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TileKey {
    pub style: BasemapStyle,
    pub z: u8,
    pub x: u32,
    pub y: u32,
}

struct LoadedTile {
    key: TileKey,
    image: Result<ColorImage, String>,
}

struct CachedTexture {
    handle: TextureHandle,
    last_used: Instant,
}

pub struct TileManager {
    textures: HashMap<TileKey, CachedTexture>,
    inflight: HashSet<TileKey>,
    failed: HashMap<TileKey, Instant>,
    queue: Arc<(Mutex<VecDeque<TileKey>>, Condvar)>,
    rx: mpsc::Receiver<LoadedTile>,
    cache_root: PathBuf,
    pub loaded_total: usize,
    pub failed_count: usize,
    pub last_error: Option<String>,
}

impl TileManager {
    pub fn new(ctx: Context) -> Self {
        let cache_root = app_data_dir().join("tiles");
        let _ = fs::create_dir_all(&cache_root);

        let queue: Arc<(Mutex<VecDeque<TileKey>>, Condvar)> =
            Arc::new((Mutex::new(VecDeque::new()), Condvar::new()));
        let (tx, rx) = mpsc::channel::<LoadedTile>();

        let client = build_http_client(10);

        for worker_idx in 0..WORKER_COUNT {
            let queue_ref = Arc::clone(&queue);
            let tx_clone = tx.clone();
            let client_clone = client.clone();
            let cache_dir = cache_root.clone();
            let ctx_clone = ctx.clone();

            let _ = thread::Builder::new()
                .name(format!("tile-worker-{worker_idx}"))
                .spawn(move || loop {
                    let key = {
                        let (lock, cvar) = &*queue_ref;
                        let mut guard = match lock.lock() {
                            Ok(g) => g,
                            Err(_) => return,
                        };
                        while guard.is_empty() {
                            guard = match cvar.wait(guard) {
                                Ok(g) => g,
                                Err(_) => return,
                            };
                        }
                        guard.pop_front()
                    };

                    let Some(key) = key else {
                        continue;
                    };

                    let result = fetch_or_load_tile(&client_clone, &cache_dir, key);
                    if tx_clone.send(LoadedTile { key, image: result }).is_err() {
                        return;
                    }
                    ctx_clone.request_repaint();
                });
        }

        Self {
            textures: HashMap::new(),
            inflight: HashSet::new(),
            failed: HashMap::new(),
            queue,
            rx,
            cache_root,
            loaded_total: 0,
            failed_count: 0,
            last_error: None,
        }
    }

    pub fn poll(&mut self, ctx: &Context) {
        let mut uploaded = 0usize;
        while uploaded < 16 {
            match self.rx.try_recv() {
                Ok(msg) => {
                    self.inflight.remove(&msg.key);
                    match msg.image {
                        Ok(color_image) => {
                            let name = format!(
                                "tile-{}-{}-{}-{}",
                                msg.key.style.cache_key(),
                                msg.key.z,
                                msg.key.x,
                                msg.key.y
                            );
                            let handle =
                                ctx.load_texture(name, color_image, TextureOptions::LINEAR);
                            self.textures.insert(
                                msg.key,
                                CachedTexture {
                                    handle,
                                    last_used: Instant::now(),
                                },
                            );
                            self.failed.remove(&msg.key);
                            self.loaded_total += 1;
                            self.last_error = None;
                            uploaded += 1;
                        }
                        Err(err) => {
                            self.failed.insert(msg.key, Instant::now());
                            self.failed_count += 1;
                            self.last_error = Some(err);
                        }
                    }
                }
                Err(mpsc::TryRecvError::Empty) | Err(mpsc::TryRecvError::Disconnected) => break,
            }
        }

        if self.textures.len() > MAX_RAM_TEXTURES {
            self.evict_lru();
        }
    }

    pub fn get_or_request(&mut self, key: TileKey) -> Option<&TextureHandle> {
        if let Some(entry) = self.textures.get_mut(&key) {
            entry.last_used = Instant::now();
            return Some(&entry.handle);
        }

        let retry_ready = self
            .failed
            .get(&key)
            .map(|t| t.elapsed() > Duration::from_secs(25))
            .unwrap_or(true);

        if retry_ready && !self.inflight.contains(&key) {
            self.inflight.insert(key);
            let (lock, cvar) = &*self.queue;
            if let Ok(mut guard) = lock.lock() {
                // Keep queue fresh with latest viewport tiles
                if guard.len() > 64 {
                    guard.pop_back();
                }
                guard.push_front(key);
                cvar.notify_one();
            }
        }

        None
    }

    /// Looks up a loaded ancestor tile (1..=3 zoom levels higher) and returns the handle + UV crop.
    pub fn find_parent_fallback(&self, key: TileKey) -> Option<(&TextureHandle, egui::Rect)> {
        let mut pz = key.z;
        let mut px = key.x;
        let mut py = key.y;

        for shift in 1..=3u32 {
            if pz == 0 {
                break;
            }
            pz -= 1;
            px /= 2;
            py /= 2;
            let parent_key = TileKey {
                style: key.style,
                z: pz,
                x: px,
                y: py,
            };
            if let Some(entry) = self.textures.get(&parent_key) {
                let divisor = (1u32 << shift) as f32;
                let ox = (key.x - (px << shift)) as f32 / divisor;
                let oy = (key.y - (py << shift)) as f32 / divisor;
                let span = 1.0 / divisor;
                let uv = egui::Rect::from_min_max(
                    egui::pos2(ox, oy),
                    egui::pos2(ox + span, oy + span),
                );
                return Some((&entry.handle, uv));
            }
        }
        None
    }

    pub fn inflight_count(&self) -> usize {
        self.inflight.len()
    }

    pub fn clear_failed(&mut self) {
        self.failed.clear();
        self.last_error = None;
    }

    pub fn cache_dir(&self) -> &PathBuf {
        &self.cache_root
    }

    fn evict_lru(&mut self) {
        let target = (MAX_RAM_TEXTURES * 3) / 4;
        let mut entries: Vec<(TileKey, Instant)> = self
            .textures
            .iter()
            .map(|(k, v)| (*k, v.last_used))
            .collect();
        entries.sort_by_key(|(_, ts)| *ts);
        let remove_count = entries.len().saturating_sub(target);
        for (k, _) in entries.into_iter().take(remove_count) {
            self.textures.remove(&k);
        }
    }
}

fn tile_disk_path(cache_root: &PathBuf, key: TileKey) -> PathBuf {
    cache_root
        .join(key.style.cache_key())
        .join(key.z.to_string())
        .join(key.x.to_string())
        .join(format!("{}.tile", key.y))
}

fn fetch_or_load_tile(
    client: &reqwest::blocking::Client,
    cache_root: &PathBuf,
    key: TileKey,
) -> Result<ColorImage, String> {
    let disk_path = tile_disk_path(cache_root, key);
    if let Ok(bytes) = fs::read(&disk_path) {
        if let Ok(img) = decode_tile_bytes(&bytes, key.style.apply_dark_filter()) {
            return Ok(img);
        }
        let _ = fs::remove_file(&disk_path);
    }

    let url = key.style.tile_url(key.z, key.x, key.y);
    let resp = client
        .get(&url)
        .send()
        .map_err(|err| format!("Tile network error: {err}"))?;
    if !resp.status().is_success() {
        return Err(format!("Tile HTTP {}", resp.status().as_u16()));
    }
    let bytes = resp
        .bytes()
        .map_err(|err| format!("Tile read error: {err}"))?;
    if bytes.is_empty() || bytes.len() > 4 * 1024 * 1024 {
        return Err("Unexpected tile payload size".to_string());
    }

    let color_img = decode_tile_bytes(&bytes, key.style.apply_dark_filter())?;
    if let Some(parent) = disk_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(&disk_path, &bytes);
    Ok(color_img)
}

fn decode_tile_bytes(bytes: &[u8], dark_filter: bool) -> Result<ColorImage, String> {
    let dyn_img = image::load_from_memory(bytes)
        .map_err(|err| format!("Tile decode failed: {err}"))?;
    let mut rgba = dyn_img.to_rgba8();
    if dark_filter {
        // Hue-preserving dark cartography transform: invert luminance while rotating hue 180 deg
        // so streets stay crisp, water becomes deep slate blue, and text labels stay readable.
        for px in rgba.chunks_exact_mut(4) {
            let r = 1.0_f32 - (px[0] as f32 / 255.0);
            let g = 1.0_f32 - (px[1] as f32 / 255.0);
            let b = 1.0_f32 - (px[2] as f32 / 255.0);
            let lum = 0.299 * r + 0.587 * g + 0.114 * b;
            // Hue rotate 180 degrees via channel reflection around luminance, then cool obsidian tint
            let hr = (2.0 * lum - r).clamp(0.0, 1.0);
            let hg = (2.0 * lum - g).clamp(0.0, 1.0);
            let hb = (2.0 * lum - b).clamp(0.0, 1.0);
            let mix = 0.65_f32;
            let nr = (lum * (1.0 - mix) + hr * mix) * 0.90 + 0.03;
            let ng = (lum * (1.0 - mix) + hg * mix) * 0.94 + 0.04;
            let nb = (lum * (1.0 - mix) + hb * mix) * 1.05 + 0.06;
            px[0] = (nr.clamp(0.0, 1.0) * 255.0) as u8;
            px[1] = (ng.clamp(0.0, 1.0) * 255.0) as u8;
            px[2] = (nb.clamp(0.0, 1.0) * 255.0) as u8;
        }
    }
    let size = [rgba.width() as usize, rgba.height() as usize];
    Ok(ColorImage::from_rgba_unmultiplied(size, rgba.as_raw()))
}
