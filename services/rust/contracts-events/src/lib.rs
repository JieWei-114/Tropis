//! The event-bus contracts for Rust: one type per message of
//! `proto/events/v1`, reading and writing the protojson the backend
//! publishes (camelCase fields, every implicit field written, unknown fields
//! ignored on read). The golden vectors in `proto/events/v1/testdata` are
//! checked against these types (tests/golden.rs).
//!
//! The event type and topic of each message are its `(tropis.events.v1.event)`
//! option; prost does not keep custom options, so a Rust consumer names its
//! topic and type itself, as `EventOptions` documents.

pub mod wkt;

/// `tropis.events.v1`. Generated code (prost, pbjson), not held to our lints.
#[allow(clippy::all)]
pub mod v1 {
    include!(concat!(env!("OUT_DIR"), "/tropis.events.v1.rs"));
    include!(concat!(env!("OUT_DIR"), "/tropis.events.v1.serde.rs"));
}
