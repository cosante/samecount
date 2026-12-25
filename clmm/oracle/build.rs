fn main() {
    let lib = format!("{}/../native/out", std::env::var("CARGO_MANIFEST_DIR").unwrap());
    println!("cargo:rustc-link-search=native={lib}");
    println!("cargo:rustc-link-lib=static=native");
    println!("cargo:rerun-if-changed={lib}/libnative.a");
}
