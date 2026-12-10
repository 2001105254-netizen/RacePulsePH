fn main() {
    println!("cargo:rerun-if-changed=assets/icon.ico");
    println!("cargo:rerun-if-changed=assets/icon.png");

    #[cfg(target_os = "windows")]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/icon.ico");
        res.set("ProductName", "RacePulse GPX Studio");
        res.set(
            "FileDescription",
            "RacePulse GPX Studio - Native Rust GPX Route Creator",
        );
        res.set("CompanyName", "RacePulsePH");
        if let Err(err) = res.compile() {
            panic!("Failed to embed Windows icon resource: {err}");
        }
    }
}
