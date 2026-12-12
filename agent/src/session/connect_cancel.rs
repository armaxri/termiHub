//! Cancelling a `connection.create` in flight (#7397).
//!
//! The transport loop gives every `connection.create` its own
//! [`CancellationToken`] and runs the request inside [`scope`]. The token
//! fires on the desktop's `request.cancel` for that request, on
//! `agent.shutdown` and when the desktop goes away. The session manager reads
//! it with [`current`] and, when it fires, tears the half-made connection
//! down: the session daemon is killed and reaped, the prompt relay is dropped
//! (which closes an open one-time-code dialog on the desktop), and the
//! reserved session slot is released. The create then answers
//! `REQUEST_CANCELLED`.
//!
//! A task-local rather than a parameter: the token crosses the JSON-RPC
//! dispatcher, which takes only the request line.

use std::future::Future;

use tokio_util::sync::CancellationToken;

tokio::task_local! {
    static CONNECT_CANCEL: CancellationToken;
}

/// Run `future` with `token` as the cancel signal of the connect it makes.
pub async fn scope<F: Future>(token: CancellationToken, future: F) -> F::Output {
    CONNECT_CANCEL.scope(token, future).await
}

/// The cancel signal of the connect running in this task: a token that never
/// fires outside [`scope`] (tests, direct calls).
pub fn current() -> CancellationToken {
    CONNECT_CANCEL
        .try_with(CancellationToken::clone)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn current_is_the_scoped_token() {
        let token = CancellationToken::new();
        let seen = scope(token.clone(), async { current() }).await;
        token.cancel();
        assert!(seen.is_cancelled());
    }

    #[tokio::test]
    async fn outside_a_scope_the_token_never_fires() {
        assert!(!current().is_cancelled());
    }
}
