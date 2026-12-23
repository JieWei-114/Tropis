//! `google.protobuf.Struct`, `Value` and `ListValue` with their protojson
//! form: any JSON object, value or array (event `metadata` and `props`).
//!
//! Written here rather than taken from `pbjson-types`, which brings the
//! unmaintained `chrono` (RUSTSEC-2026-0543) for the timestamp types no event
//! uses; `prost-types` has the messages but no serde.

use std::collections::BTreeMap;
use std::fmt;

use serde::de::{Deserialize, Deserializer, Error as _, MapAccess, SeqAccess, Visitor};
use serde::ser::{Error as _, Serialize, Serializer};

/// A JSON object.
#[derive(Clone, PartialEq, ::prost::Message)]
pub struct Struct {
    #[prost(btree_map = "string, message", tag = "1")]
    pub fields: BTreeMap<String, Value>,
}

/// Any JSON value. Numbers are doubles, as in JSON itself.
#[derive(Clone, PartialEq, ::prost::Message)]
pub struct Value {
    #[prost(oneof = "Kind", tags = "1, 2, 3, 4, 5, 6")]
    pub kind: Option<Kind>,
}

/// The one kind a [`Value`] holds.
#[derive(Clone, PartialEq, ::prost::Oneof)]
pub enum Kind {
    /// `google.protobuf.NullValue`, whose only value is 0.
    #[prost(int32, tag = "1")]
    Null(i32),
    #[prost(double, tag = "2")]
    Number(f64),
    #[prost(string, tag = "3")]
    String(String),
    #[prost(bool, tag = "4")]
    Bool(bool),
    #[prost(message, tag = "5")]
    Struct(Struct),
    #[prost(message, tag = "6")]
    List(ListValue),
}

/// A JSON array.
#[derive(Clone, PartialEq, ::prost::Message)]
pub struct ListValue {
    #[prost(message, repeated, tag = "1")]
    pub values: Vec<Value>,
}

impl From<Kind> for Value {
    fn from(kind: Kind) -> Self {
        Self { kind: Some(kind) }
    }
}

impl Serialize for Struct {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_map(&self.fields)
    }
}

impl Serialize for ListValue {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_seq(&self.values)
    }
}

impl Serialize for Value {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match &self.kind {
            Some(Kind::Null(_)) => s.serialize_unit(),
            // JSON has no NaN or infinity; protojson refuses them in a Value.
            Some(Kind::Number(n)) if !n.is_finite() => {
                Err(S::Error::custom("a Value cannot hold a non-finite number"))
            }
            Some(Kind::Number(n)) => s.serialize_f64(*n),
            Some(Kind::String(v)) => s.serialize_str(v),
            Some(Kind::Bool(v)) => s.serialize_bool(*v),
            Some(Kind::Struct(v)) => v.serialize(s),
            Some(Kind::List(v)) => v.serialize(s),
            None => Err(S::Error::custom("a Value must have a kind")),
        }
    }
}

impl<'de> Deserialize<'de> for Struct {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        BTreeMap::deserialize(d).map(|fields| Self { fields })
    }
}

impl<'de> Deserialize<'de> for ListValue {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Vec::deserialize(d).map(|values| Self { values })
    }
}

impl<'de> Deserialize<'de> for Value {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        d.deserialize_any(ValueVisitor)
    }
}

struct ValueVisitor;

impl<'de> Visitor<'de> for ValueVisitor {
    type Value = Value;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON value")
    }

    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Kind::Null(0).into())
    }

    fn visit_bool<E>(self, v: bool) -> Result<Value, E> {
        Ok(Kind::Bool(v).into())
    }

    fn visit_i64<E>(self, v: i64) -> Result<Value, E> {
        Ok(Kind::Number(v as f64).into())
    }

    fn visit_u64<E>(self, v: u64) -> Result<Value, E> {
        Ok(Kind::Number(v as f64).into())
    }

    fn visit_f64<E: serde::de::Error>(self, v: f64) -> Result<Value, E> {
        if !v.is_finite() {
            return Err(E::custom("a Value cannot hold a non-finite number"));
        }
        Ok(Kind::Number(v).into())
    }

    fn visit_str<E>(self, v: &str) -> Result<Value, E> {
        Ok(Kind::String(v.to_owned()).into())
    }

    fn visit_string<E>(self, v: String) -> Result<Value, E> {
        Ok(Kind::String(v).into())
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        let mut values = Vec::new();
        while let Some(v) = seq.next_element()? {
            values.push(v);
        }
        Ok(Kind::List(ListValue { values }).into())
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        let mut fields = BTreeMap::new();
        while let Some((k, v)) = map.next_entry::<String, Value>()? {
            if fields.insert(k, v).is_some() {
                return Err(A::Error::custom("duplicate key in a JSON object"));
            }
        }
        Ok(Kind::Struct(Struct { fields }).into())
    }
}
