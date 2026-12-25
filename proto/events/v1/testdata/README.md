# Event golden vectors

One file per event type: a JSON array of `data` values exactly as the
publisher puts them on the wire today. Every language that reads the events
proves against the same files that it accepts them:

- TypeScript (`packages/contracts-events`): `encodeEventData` gives each
  one back unchanged, so the wire did not move when the proto became the
  source; `decodeEventData` reads each one.
- Java (`services/flink`): the analytics vectors parse into the generated
  message and into the job's `AppEvent`, and the tracking vectors into the
  lake's rows.
- Rust (`services/rust/contracts-events`): every vector parses into its
  generated message and is written back unchanged.

A new field goes into the proto and into a vector here, in the same change.
