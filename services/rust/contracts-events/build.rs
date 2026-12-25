//! Generates the event messages from proto/events/v1, the files the
//! backend's TypeScript (buf generate) and the Flink job's Java (Maven) are
//! generated from, plus their protojson serde (pbjson).
//!
//! prost-build shells out to `protoc`, like the keys service's build.

use std::path::PathBuf;

const ROOT: &str = "../../../proto";
const FILES: [&str; 6] = [
    "events/v1/options.proto",
    "events/v1/user.proto",
    "events/v1/analytics.proto",
    "events/v1/tracking.proto",
    "events/v1/tenant.proto",
    "events/v1/audit.proto",
];

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let protos: Vec<String> = FILES.iter().map(|f| format!("{ROOT}/{f}")).collect();
    let descriptors = PathBuf::from(std::env::var("OUT_DIR")?).join("events.bin");

    prost_build::Config::new()
        .file_descriptor_set_path(&descriptors)
        .compile_well_known_types()
        // Struct, Value and ListValue with protojson serde (src/wkt.rs):
        // metadata and props are JSON objects on the wire. An event that uses
        // another well-known type does not compile until wkt.rs has it.
        .extern_path(".google.protobuf", "crate::wkt")
        .compile_protos(&protos, &[ROOT])?;

    pbjson_build::Builder::new()
        .register_descriptors(&std::fs::read(&descriptors)?)?
        // Written with every implicit field, as the backend writes them;
        // read tolerating fields a newer publisher added.
        .emit_fields()
        .ignore_unknown_fields()
        .build(&[".tropis.events.v1"])?;

    for p in &protos {
        println!("cargo:rerun-if-changed={p}");
    }
    Ok(())
}
