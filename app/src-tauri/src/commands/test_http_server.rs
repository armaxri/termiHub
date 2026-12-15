//! A tiny local HTTP/1.1 fixture server for the plugin fetch tests.
//!
//! Serves a fixed route table from `127.0.0.1:<ephemeral>` over plain HTTP —
//! the fetch helpers accept `http://` only under `FetchPolicy::TEST_ALLOW_HTTP`.
//! Each connection answers one request and closes — except the [`Route::Stall`]
//! and [`Route::Dribble`] fixtures of the updater timeout tests (#7670).

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

/// One canned response.
#[derive(Clone)]
pub enum Route {
    /// `200 OK` with `Content-Length`.
    Body(Vec<u8>),
    /// `200 OK` without `Content-Length` — the body is delimited by closing the
    /// connection, so only the streaming cap can stop an oversize body.
    UnsizedBody(Vec<u8>),
    /// `302 Found` to the given absolute location.
    Redirect(String),
    /// A bare status code with an empty body.
    Status(u16),
    /// Read the request, then never answer while holding the connection open:
    /// a middlebox that accepts and goes silent (#7670).
    Stall,
    /// `200 OK` with `Content-Length` for the whole body, then the body one
    /// byte every `interval`. With `stall_after: Some(n)` the server goes
    /// silent after `n` bytes and holds the connection open (#7670).
    Dribble {
        /// The full body the `Content-Length` announces.
        body: Vec<u8>,
        /// The pause before each byte.
        interval: Duration,
        /// Go silent after this many bytes.
        stall_after: Option<usize>,
    },
}

/// How long a stalled fixture holds its connection: far past any test.
const HOLD_OPEN: Duration = Duration::from_secs(3600);

/// A running fixture server; dropped with the test's runtime.
pub struct TestServer {
    base: String,
}

impl TestServer {
    /// Start serving `routes` (path → response). Unknown paths answer 404.
    pub async fn start(routes: Vec<(&str, Route)>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let base = format!("http://{}", listener.local_addr().expect("addr"));
        let routes: Arc<HashMap<String, Route>> = Arc::new(
            routes
                .into_iter()
                .map(|(p, r)| (p.to_string(), r))
                .collect(),
        );
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let routes = Arc::clone(&routes);
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 1024];
                    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                        match socket.read(&mut chunk).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => buf.extend_from_slice(&chunk[..n]),
                        }
                    }
                    let request = String::from_utf8_lossy(&buf);
                    let path = request.split_whitespace().nth(1).unwrap_or("/").to_string();
                    let (head, body) = match routes.get(&path).cloned() {
                        Some(Route::Stall) => {
                            tokio::time::sleep(HOLD_OPEN).await;
                            return;
                        }
                        Some(Route::Dribble {
                            body,
                            interval,
                            stall_after,
                        }) => {
                            let head = format!(
                                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                body.len()
                            );
                            if socket.write_all(head.as_bytes()).await.is_err() {
                                return;
                            }
                            for (sent, byte) in body.iter().enumerate() {
                                if stall_after == Some(sent) {
                                    tokio::time::sleep(HOLD_OPEN).await;
                                    return;
                                }
                                tokio::time::sleep(interval).await;
                                if socket.write_all(&[*byte]).await.is_err() {
                                    return;
                                }
                                let _ = socket.flush().await;
                            }
                            let _ = socket.shutdown().await;
                            return;
                        }
                        Some(Route::Body(body)) => (
                            format!(
                                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                body.len()
                            ),
                            body,
                        ),
                        Some(Route::UnsizedBody(body)) => (
                            "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_string(),
                            body,
                        ),
                        Some(Route::Redirect(location)) => (
                            format!(
                                "HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            ),
                            Vec::new(),
                        ),
                        Some(Route::Status(code)) => (
                            format!(
                                "HTTP/1.1 {code} Status\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            ),
                            Vec::new(),
                        ),
                        None => (
                            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                                .to_string(),
                            Vec::new(),
                        ),
                    };
                    let _ = socket.write_all(head.as_bytes()).await;
                    let _ = socket.write_all(&body).await;
                    let _ = socket.shutdown().await;
                });
            }
        });
        Self { base }
    }

    /// The absolute `http://` URL of `path` on this server.
    pub fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }
}
