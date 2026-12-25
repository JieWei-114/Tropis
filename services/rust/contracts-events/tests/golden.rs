//! Every golden vector (proto/events/v1/testdata) reads into its message and
//! writes back as the same JSON: the Rust types agree with what the backend
//! publishes. Numbers are compared as numbers (a Struct holds doubles, so 42
//! comes back as 42.0).

use contracts_events::v1::{
    AnalyticsEventRecorded, AuditEntryRecorded, TenantSuspended, TrackingBatchReceived,
    UserCreated, UserDeleted, UserErased, UserUpdated,
};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;

fn vectors(event_type: &str) -> Vec<Value> {
    let path = format!(
        "{}/../../../proto/events/v1/testdata/{event_type}.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{path}: {e}"))
}

/// The same value with every number as an f64.
fn normalized(v: &Value) -> Value {
    match v {
        Value::Number(n) => serde_json::json!(n.as_f64()),
        Value::Array(a) => Value::Array(a.iter().map(normalized).collect()),
        Value::Object(o) => {
            Value::Object(o.iter().map(|(k, v)| (k.clone(), normalized(v))).collect())
        }
        other => other.clone(),
    }
}

fn round_trips<T: DeserializeOwned + Serialize>(event_type: &str) {
    let all = vectors(event_type);
    assert!(!all.is_empty(), "{event_type}: no vectors");
    for v in all {
        let message: T =
            serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{event_type}: {e}: {v}"));
        let back = serde_json::to_value(&message).expect("serialize");
        assert_eq!(normalized(&back), normalized(&v), "{event_type}");
    }
}

#[test]
fn user_events_round_trip() {
    round_trips::<UserCreated>("identity.user.created");
    round_trips::<UserUpdated>("identity.user.updated");
    round_trips::<UserDeleted>("identity.user.deleted");
    round_trips::<UserErased>("identity.user.erased");
}

#[test]
fn tenant_events_round_trip() {
    round_trips::<TenantSuspended>("tenancy.tenant.suspended");
}

#[test]
fn audit_entries_round_trip() {
    round_trips::<AuditEntryRecorded>("audit.entry.recorded");
}

#[test]
fn analytics_events_round_trip() {
    round_trips::<AnalyticsEventRecorded>("analytics.event.recorded");
}

#[test]
fn tracking_batches_round_trip() {
    round_trips::<TrackingBatchReceived>("tracking.batch.received");
}

/// The hand-written Struct (src/wkt.rs) keeps the protobuf wire format too:
/// every kind of JSON value survives the binary encoding, and the bytes are
/// those of google/protobuf/struct.proto.
#[test]
fn a_struct_keeps_every_json_kind_and_the_protobuf_wire_format() {
    use contracts_events::wkt::Struct;
    use prost::Message;

    let json = serde_json::json!({
        "null": null, "bool": true, "int": 7, "float": -2.5, "text": "é",
        "list": [1, [], {"deep": [null]}], "object": {}
    });
    let read: Struct = serde_json::from_value(json.clone()).unwrap();
    let decoded = Struct::decode(read.encode_to_vec().as_slice()).unwrap();
    assert_eq!(
        normalized(&serde_json::to_value(&decoded).unwrap()),
        normalized(&json)
    );

    // {"a": "b"}: fields(1) { key(1): "a", value(2) { string_value(3): "b" } }
    let small: Struct = serde_json::from_value(serde_json::json!({"a": "b"})).unwrap();
    assert_eq!(
        small.encode_to_vec(),
        [0x0a, 0x08, 0x0a, 0x01, b'a', 0x12, 0x03, 0x1a, 0x01, b'b']
    );
}

#[test]
fn unknown_fields_are_ignored_and_wrong_types_refused() {
    let read: UserDeleted =
        serde_json::from_value(serde_json::json!({"userId": "u", "addedLater": 1})).unwrap();
    assert_eq!(read.user_id, "u");

    let wrong = serde_json::from_value::<AnalyticsEventRecorded>(
        serde_json::json!({"timestamp": "yesterday"}),
    );
    assert!(wrong.is_err());
}
