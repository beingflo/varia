use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Map, Value};

/// A JSON object an emitter builds up field by field.
///
/// Cloning the handle is cheap; every clone writes to the same object.
#[derive(Clone)]
pub struct Event {
    inner: Arc<Inner>,
}

struct Inner {
    source: String,
    timestamp_us: i64,
    /// `None` once the event has been handed to the exporter. Holding the
    /// snapshot in the same lock makes closing the event race-free: a writer
    /// either sees an open event or sees that it is closed.
    fields: Mutex<Option<Map<String, Value>>>,
}

/// The snapshot handed to the exporter. No fields can be added after this.
pub(crate) struct FinishedEvent {
    pub(crate) source: String,
    pub(crate) timestamp_us: i64,
    pub(crate) data: Map<String, Value>,
    /// Approximate serialized size, used to bound a batch.
    pub(crate) size: usize,
}

impl Event {
    pub fn new(source: impl Into<String>) -> Self {
        Self {
            inner: Arc::new(Inner {
                source: source.into(),
                timestamp_us: now_us(),
                fields: Mutex::new(Some(Map::new())),
            }),
        }
    }

    /// Set a top-level field. Last write wins. A finished event ignores writes.
    pub fn add<T: Serialize>(&self, key: &str, value: T) {
        let Ok(value) = serde_json::to_value(value) else {
            return;
        };
        let mut fields = self.fields();
        if let Some(fields) = fields.as_mut() {
            fields.insert(key.to_string(), value);
        }
    }

    /// Snapshot and close the event. Returns `None` if it was already closed.
    pub(crate) fn finish(&self) -> Option<FinishedEvent> {
        let mut fields = self.fields();
        let data = fields.take()?;
        let size = serde_json::to_vec(&data)
            .map(|json| json.len())
            .unwrap_or(0)
            + 64;
        Some(FinishedEvent {
            source: self.inner.source.clone(),
            timestamp_us: self.inner.timestamp_us,
            data,
            size,
        })
    }

    fn fields(&self) -> MutexGuard<'_, Option<Map<String, Value>>> {
        self.inner
            .fields
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn now_us() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_micros() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn add_sets_fields_and_finish_closes_the_event() {
        let event = Event::new("test");
        event.add("accounts", 2);
        let finished = event.finish().expect("event was open");

        assert_eq!(finished.data["accounts"], json!(2));
        assert!(event.finish().is_none());
    }

    #[test]
    fn finished_event_ignores_late_writes() {
        let event = Event::new("test");
        let finished = event.finish().expect("open event");
        event.add("late", true);
        assert!(finished.data.get("late").is_none());
        assert!(event.finish().is_none());
    }
}
