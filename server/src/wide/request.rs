use std::any::Any;
use std::time::Instant;

use axum::{
    body::Body,
    extract::{Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::Next,
    response::Response,
};

use super::event::Event;
use super::sink::Sink;

/// Record one API request as one wide event.
///
/// The event is created before the request is routed and closed once the
/// response headers are ready. It is available through the task-local
/// `wide::current()`, which is what lets a handler add its own fields without
/// threading a handle through every function signature.
///
/// The layer wraps the whole app so the event carries the full path; any path
/// outside `/api/` is passed straight through, so the SPA and its assets are
/// never observed.
pub async fn middleware(State(sink): State<Sink>, request: Request, next: Next) -> Response {
    // The layer wraps the whole app so the event sees the full path; static
    // responses are left alone.
    if !request.uri().path().starts_with("/api/") {
        return next.run(request).await;
    }
    let started = Instant::now();
    let event = Event::new(sink.source());
    capture_request(&event, &request);

    let response = super::scope(event.clone(), next.run(request)).await;

    capture_response(&event, &response);
    event.add(
        "latency_ns",
        i64::try_from(started.elapsed().as_nanos()).unwrap_or(i64::MAX),
    );
    if response.status().is_server_error() {
        event.error("error", format!("Status code: {}", response.status()));
    }

    // A clean sync with no ops in or out is a poll, not an event; the handler
    // suppresses it. Errors and anything with traffic are always sent.
    if !event.is_suppressed() {
        sink.send(event);
    }
    response
}

/// Turn a panic in the inner service into a 500 and add the panic message to
/// the request event. Layered inside `middleware`, so the event is still in
/// scope when the panic is caught.
pub fn panic_response(error: Box<dyn Any + Send + 'static>) -> Response {
    let message = if let Some(message) = error.downcast_ref::<String>() {
        message.clone()
    } else if let Some(message) = error.downcast_ref::<&str>() {
        (*message).to_string()
    } else {
        "unknown panic payload".to_string()
    };

    eprintln!("varia: request panicked: {message}");
    super::error("panic", &message);

    let mut response = Response::new(Body::from("Internal Server Error"));
    *response.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    response
}

fn capture_request(event: &Event, request: &Request) {
    let headers = request.headers();
    event.add("method", request.method().as_str());
    event.add("path", request.uri().path());
    event.add("user_agent", header_value(headers, header::USER_AGENT));
    if let Ok(length) = header_value(headers, header::CONTENT_LENGTH).parse::<i64>() {
        event.add("request_bytes", length);
    }
}

fn capture_response(event: &Event, response: &Response) {
    let status = response.status();
    let headers = response.headers();
    event.add("status", status.as_u16());
    event.add("content_type", header_value(headers, header::CONTENT_TYPE));
    if let Ok(length) = header_value(headers, header::CONTENT_LENGTH).parse::<i64>() {
        event.add("response_bytes", length);
    }
}

fn header_value(headers: &HeaderMap, name: header::HeaderName) -> &str {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, middleware, routing::get};
    use tower::ServiceExt;
    use tower_http::catch_panic::CatchPanicLayer;

    use crate::wide::sink::test_sink;/// SVC-017

    #[tokio::test]
    async fn a_request_becomes_one_event() {
        let sink = test_sink(16);
        let app = Router::new()
            .route(
                "/api/sync",
                get(|| async {
                    crate::wide::add("ops_in", 2);
                    "ok"
                }),
            )
            .layer(middleware::from_fn_with_state(sink.clone(), super::middleware));

        let response = app
            .oneshot(
                Request::builder()
                    .uri("/api/sync")
                    .header(header::USER_AGENT, "test-client")
                    .header(header::CONTENT_LENGTH, "0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let events = sink.take_events();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data["method"], "GET");
        assert_eq!(events[0].data["path"], "/api/sync");
        assert_eq!(events[0].data["status"], 200);
        assert_eq!(events[0].data["user_agent"], "test-client");
        assert_eq!(events[0].data["request_bytes"], 0);
        assert_eq!(events[0].data["ops_in"], 2);
        assert!(events[0].data["latency_ns"].as_i64().unwrap() >= 0);
    }/// SVC-018

    #[tokio::test]
    async fn a_suppressed_event_is_not_sent() {
        let sink = test_sink(16);
        let app = Router::new()
            .route(
                "/api/sync",
                get(|| async {
                    crate::wide::suppress();
                    "ok"
                }),
            )
            .layer(middleware::from_fn_with_state(sink.clone(), super::middleware));

        let response = app
            .oneshot(
                Request::builder()
                    .uri("/api/sync")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert!(sink.take_events().is_empty());
    }

    async fn boom() -> &'static str {
        panic!("boom")
    }

    #[tokio::test]
    async fn panics_become_a_500_event() {
        let sink = test_sink(16);
        let app = Router::new()
            .route("/api/sync", get(boom))
            .layer(CatchPanicLayer::custom(super::panic_response))
            .layer(middleware::from_fn_with_state(sink.clone(), super::middleware));

        let response = app
            .oneshot(
                Request::builder()
                    .uri("/api/sync")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
        let events = sink.take_events();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data["status"], 500);
        assert_eq!(events[0].data["errors"][0]["event"], "panic");
        assert_eq!(events[0].data["errors"][0]["error"], "boom");
    }
}
