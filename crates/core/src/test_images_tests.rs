//! Unit tests for [`crate::test_images`] (#7210): the mirror routing, the pull
//! error classification, the backoff policy and both retry loops (with a fake
//! pull and a recorded sleep, so no daemon and no real wait).

use std::cell::RefCell;
use std::time::Duration;

use crate::test_images::{
    classify_pull_error, describe_pull_failure, mirrored, next_step, pull_from_mirrors,
    pull_from_mirrors_blocking, pull_sources, pull_with_retry, pull_with_retry_blocking,
    registry_of, split_reference, PullErrorKind, PullPolicy, PullStep, ALPINE_3, ALPINE_LATEST,
    LIBRARY_MIRRORS, TEST_IMAGES, TEST_IMAGE_MIRROR,
};

/// The exact error ECR Public answered on 2026-12-25 (#8809).
const ECR_DATA_LIMIT: &str = "500: error from registry: Data limit exceeded";

/// The exact error PR #7206's CI hit (bollard `Display` of the stream error).
const HUB_429: &str = "Docker responded with status code 429: toomanyrequests: You have \
    reached your unauthenticated pull rate limit. https://www.docker.com/increase-rate-limit";

fn policy(attempts: u32) -> PullPolicy {
    PullPolicy {
        attempts,
        initial_backoff: Duration::from_secs(5),
        max_backoff: Duration::from_secs(60),
    }
}

#[test]
fn test_images_come_from_the_ecr_public_library_mirror() {
    assert_eq!(TEST_IMAGE_MIRROR, "public.ecr.aws/docker/library");
    assert_eq!(ALPINE_3, mirrored("alpine:3"));
    assert_eq!(ALPINE_LATEST, mirrored("alpine:latest"));
    assert_eq!(registry_of(ALPINE_3), "public.ecr.aws");
}

#[test]
fn mirrored_leaves_qualified_and_namespaced_references_alone() {
    assert_eq!(mirrored("ubuntu"), "public.ecr.aws/docker/library/ubuntu");
    for image in [
        "gcr.io/distroless/python3-debian12:latest",
        "public.ecr.aws/docker/library/alpine:3",
        "someuser/image:1",
    ] {
        assert_eq!(mirrored(image), image);
    }
}

#[test]
fn registry_of_names_docker_hub_for_short_and_namespaced_names() {
    assert_eq!(registry_of("alpine:3"), "docker.io");
    assert_eq!(registry_of("someuser/image"), "docker.io");
    assert_eq!(registry_of("gcr.io/distroless/static"), "gcr.io");
    assert_eq!(registry_of("localhost/x"), "localhost");
    assert_eq!(registry_of("host:5000/x"), "host:5000");
}

#[test]
fn rate_limit_errors_classify_as_rate_limited() {
    for msg in [
        HUB_429,
        "Error response from daemon: toomanyrequests: Rate exceeded",
        "429 Too Many Requests",
        "You have reached your pull rate limit",
    ] {
        assert_eq!(
            classify_pull_error(msg),
            PullErrorKind::RateLimited,
            "{msg}"
        );
    }
}

#[test]
fn server_and_network_errors_classify_as_transient() {
    for msg in [
        "Docker responded with status code 500: Requesting bearer token: invalid status code from registry 500",
        "received unexpected HTTP status: 503 Service Unavailable",
        "net/http: TLS handshake timeout",
        "read tcp 1.2.3.4:5->6.7.8.9:443: read: connection reset by peer",
        "502 Bad Gateway",
    ] {
        assert_eq!(classify_pull_error(msg), PullErrorKind::Transient, "{msg}");
    }
}

#[test]
fn missing_images_classify_as_permanent_even_with_digits_in_them() {
    for msg in [
        "manifest for alpine:9 not found: manifest unknown",
        "no matching manifest for windows/amd64 in the manifest list entries",
        // A digest containing "429"/"500" as a substring must not count.
        "pull access denied for sha256:a4290b5000c, repository does not exist",
    ] {
        assert_eq!(classify_pull_error(msg), PullErrorKind::Permanent, "{msg}");
    }
}

#[test]
fn backoff_doubles_and_caps() {
    let p = policy(10);
    let delays: Vec<u64> = (1..=6).map(|n| p.backoff(n).as_secs()).collect();
    assert_eq!(delays, vec![5, 10, 20, 40, 60, 60]);
    assert_eq!(p.backoff(u32::MAX), Duration::from_secs(60));
}

#[test]
fn default_policy_waits_about_a_minute_over_five_attempts() {
    let p = PullPolicy::default();
    assert_eq!(p.attempts, 5);
    let total: Duration = (1..p.attempts).map(|n| p.backoff(n)).sum();
    assert_eq!(total, Duration::from_secs(75));
}

#[test]
fn next_step_retries_throttles_until_the_budget_runs_out() {
    let p = policy(3);
    assert_eq!(
        next_step(&p, ALPINE_3, 1, HUB_429),
        PullStep::Retry(Duration::from_secs(5))
    );
    assert_eq!(
        next_step(&p, ALPINE_3, 2, HUB_429),
        PullStep::Retry(Duration::from_secs(10))
    );
    assert!(matches!(
        next_step(&p, ALPINE_3, 3, HUB_429),
        PullStep::GiveUp(_)
    ));
}

#[test]
fn next_step_gives_up_at_once_on_a_permanent_error() {
    let step = next_step(&policy(5), ALPINE_3, 1, "manifest unknown");
    let PullStep::GiveUp(msg) = step else {
        panic!("permanent error retried: {step:?}");
    };
    assert!(msg.contains("not retryable"), "{msg}");
}

#[test]
fn rate_limit_message_names_the_registry_and_the_limit() {
    let msg = describe_pull_failure("alpine:3", PullErrorKind::RateLimited, 5, HUB_429);
    assert!(msg.contains("alpine:3"), "{msg}");
    assert!(msg.contains("registry docker.io"), "{msg}");
    assert!(msg.contains("429 Too Many Requests"), "{msg}");
    assert!(msg.contains("5 attempts"), "{msg}");
    assert!(msg.contains(TEST_IMAGE_MIRROR), "{msg}");
    assert!(msg.contains("toomanyrequests"), "last error kept: {msg}");
}

#[test]
fn blocking_retry_recovers_after_a_throttle() {
    let calls = RefCell::new(0u32);
    let mut slept = Vec::new();
    let result = pull_with_retry_blocking(
        ALPINE_3,
        &policy(5),
        || {
            *calls.borrow_mut() += 1;
            if *calls.borrow() < 3 {
                Err(HUB_429.to_string())
            } else {
                Ok(())
            }
        },
        |d| slept.push(d),
    );
    assert_eq!(result, Ok(()));
    assert_eq!(*calls.borrow(), 3);
    assert_eq!(slept, vec![Duration::from_secs(5), Duration::from_secs(10)]);
}

#[test]
fn blocking_retry_reports_a_clear_error_after_the_last_attempt() {
    let mut calls = 0;
    let mut slept = Vec::new();
    let result = pull_with_retry_blocking(
        ALPINE_3,
        &policy(3),
        || {
            calls += 1;
            Err(HUB_429.to_string())
        },
        |d| slept.push(d),
    );
    let msg = result.expect_err("every attempt was throttled");
    assert_eq!(calls, 3);
    assert_eq!(slept.len(), 2);
    assert!(
        msg.contains("registry public.ecr.aws rate-limited"),
        "{msg}"
    );
    assert!(msg.contains("3 attempts"), "{msg}");
}

#[test]
fn blocking_retry_does_not_sleep_on_a_permanent_error() {
    let mut calls = 0;
    let mut slept = Vec::new();
    let result = pull_with_retry_blocking(
        ALPINE_3,
        &policy(5),
        || {
            calls += 1;
            Err("manifest unknown".to_string())
        },
        |d| slept.push(d),
    );
    assert!(result.is_err());
    assert_eq!(calls, 1);
    assert!(slept.is_empty());
}

#[tokio::test]
async fn async_retry_recovers_after_a_server_error() {
    let calls = RefCell::new(0u32);
    let slept = RefCell::new(Vec::new());
    let result = pull_with_retry(
        ALPINE_3,
        &policy(4),
        || {
            *calls.borrow_mut() += 1;
            let n = *calls.borrow();
            async move {
                if n == 1 {
                    Err("status code 503: Service Unavailable".to_string())
                } else {
                    Ok(())
                }
            }
        },
        |d| {
            slept.borrow_mut().push(d);
            async {}
        },
    )
    .await;
    assert_eq!(result, Ok(()));
    assert_eq!(*calls.borrow(), 2);
    assert_eq!(*slept.borrow(), vec![Duration::from_secs(5)]);
}

#[tokio::test]
async fn async_retry_gives_up_with_the_rate_limit_message() {
    let calls = RefCell::new(0u32);
    let result = pull_with_retry(
        "alpine:3",
        &policy(2),
        || {
            *calls.borrow_mut() += 1;
            async { Err(HUB_429.to_string()) }
        },
        |_| async {},
    )
    .await;
    let msg = result.expect_err("throttled throughout");
    assert_eq!(*calls.borrow(), 2);
    assert!(msg.contains("registry docker.io rate-limited"), "{msg}");
}

// ── Ordered mirror fallback (#8809) ──────────────────────────────────

#[test]
fn library_images_are_tried_on_ecr_then_gcr_then_docker_hub() {
    assert_eq!(
        LIBRARY_MIRRORS,
        [
            TEST_IMAGE_MIRROR,
            "mirror.gcr.io/library",
            "docker.io/library"
        ]
    );
    let expected = vec![
        "public.ecr.aws/docker/library/alpine:3".to_string(),
        "mirror.gcr.io/library/alpine:3".to_string(),
        "docker.io/library/alpine:3".to_string(),
    ];
    assert_eq!(pull_sources(ALPINE_3), expected);
    assert_eq!(pull_sources("alpine:3"), expected, "short names too");
}

#[test]
fn non_library_images_have_only_themselves_to_try() {
    for image in [
        "gcr.io/distroless/python3-debian12:latest",
        "ghcr.io/user/image:1",
        "user/image",
        "public.ecr.aws/docker/library/",
        "public.ecr.aws/other/thing:1",
    ] {
        assert_eq!(pull_sources(image), vec![image.to_string()], "{image}");
    }
}

#[test]
fn split_reference_separates_repo_and_tag() {
    assert_eq!(
        split_reference(ALPINE_3),
        ("public.ecr.aws/docker/library/alpine", "3")
    );
    assert_eq!(split_reference("alpine"), ("alpine", "latest"));
    assert_eq!(
        split_reference("localhost:5000/img"),
        ("localhost:5000/img", "latest")
    );
    assert_eq!(split_reference("a@sha256:abc"), ("a@sha256:abc", ""));
}

#[test]
fn data_limit_errors_classify_as_quota_exhausted_not_transient() {
    assert_eq!(
        classify_pull_error(ECR_DATA_LIMIT),
        PullErrorKind::QuotaExhausted
    );
    assert_eq!(
        classify_pull_error("toomanyrequests: quota exceeded"),
        PullErrorKind::QuotaExhausted
    );
    // A plain 500 stays transient.
    assert_eq!(
        classify_pull_error("500 Internal Server Error"),
        PullErrorKind::Transient
    );
}

#[test]
fn next_step_gives_up_on_a_registry_at_once_on_a_data_limit() {
    match next_step(&policy(5), ALPINE_3, 1, ECR_DATA_LIMIT) {
        PullStep::GiveUp(msg) => {
            assert!(msg.contains("registry public.ecr.aws"), "{msg}");
            assert!(msg.contains("Data limit exceeded"), "{msg}");
        }
        other => panic!("expected GiveUp, got {other:?}"),
    }
}

#[test]
fn per_source_policy_keeps_three_mirrors_far_inside_the_test_timeout() {
    let p = PullPolicy::per_source();
    let waits: Duration = (1..p.attempts).map(|a| p.backoff(a)).sum();
    assert_eq!(waits, Duration::from_secs(6));
    assert!(waits * LIBRARY_MIRRORS.len() as u32 <= Duration::from_secs(30));
}

#[test]
fn blocking_mirror_walk_falls_over_from_an_exhausted_ecr_to_gcr() {
    let mut tried = Vec::new();
    let mut slept = Vec::new();
    let result = pull_from_mirrors_blocking(
        ALPINE_3,
        &PullPolicy::per_source(),
        |source| {
            tried.push(source.to_string());
            if source.starts_with("public.ecr.aws") {
                Err(ECR_DATA_LIMIT.to_string())
            } else {
                Ok(())
            }
        },
        |d| slept.push(d),
    );
    assert_eq!(result, Ok("mirror.gcr.io/library/alpine:3".to_string()));
    assert_eq!(
        tried,
        vec![
            "public.ecr.aws/docker/library/alpine:3",
            "mirror.gcr.io/library/alpine:3"
        ],
        "a data limit is not retried on the same registry"
    );
    assert!(slept.is_empty());
}

#[test]
fn blocking_mirror_walk_uses_the_first_source_when_it_works() {
    let mut tried = Vec::new();
    let result = pull_from_mirrors_blocking(
        ALPINE_LATEST,
        &PullPolicy::per_source(),
        |source| {
            tried.push(source.to_string());
            Ok(())
        },
        |_| {},
    );
    assert_eq!(result, Ok(ALPINE_LATEST.to_string()));
    assert_eq!(tried.len(), 1);
}

#[test]
fn blocking_mirror_walk_fails_with_every_registry_named() {
    let mut calls = 0;
    let mut slept = Vec::new();
    let result = pull_from_mirrors_blocking(
        ALPINE_3,
        &PullPolicy::per_source(),
        |source| {
            calls += 1;
            if source.starts_with("public.ecr.aws") {
                Err(ECR_DATA_LIMIT.to_string())
            } else if source.starts_with("mirror.gcr.io") {
                Err("manifest unknown".to_string())
            } else {
                Err(HUB_429.to_string())
            }
        },
        |d| slept.push(d),
    );
    let msg = result.expect_err("every source failed");
    // ECR once (quota), GCR once (permanent), Docker Hub three times (429).
    assert_eq!(calls, 5);
    assert_eq!(slept, vec![Duration::from_secs(2), Duration::from_secs(4)]);
    assert!(msg.contains("from any of its 3 source(s)"), "{msg}");
    assert!(msg.contains("not a code failure"), "{msg}");
    for registry in ["public.ecr.aws", "mirror.gcr.io", "docker.io"] {
        assert!(msg.contains(registry), "{registry} missing: {msg}");
    }
    assert!(msg.contains("Data limit exceeded"), "{msg}");
    assert!(msg.contains("toomanyrequests"), "{msg}");
    let ecr = msg.find("public.ecr.aws").unwrap_or(usize::MAX);
    let gcr = msg.find("- mirror.gcr.io").unwrap_or(0);
    assert!(ecr < gcr, "sources are listed in walk order: {msg}");
}

#[tokio::test]
async fn async_mirror_walk_falls_over_in_order() {
    let tried = RefCell::new(Vec::new());
    let result = pull_from_mirrors(
        ALPINE_3,
        &PullPolicy::per_source(),
        |source| {
            tried.borrow_mut().push(source.clone());
            async move {
                if source.starts_with("docker.io") {
                    Ok(())
                } else {
                    Err(ECR_DATA_LIMIT.to_string())
                }
            }
        },
        |_| async {},
    )
    .await;
    assert_eq!(result, Ok("docker.io/library/alpine:3".to_string()));
    assert_eq!(tried.borrow().len(), 3);
}

#[test]
fn ci_image_list_matches_the_test_images() {
    let listed: Vec<&str> = include_str!("../../../.github/test-images.txt")
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .collect();
    assert_eq!(
        listed,
        TEST_IMAGES.to_vec(),
        ".github/test-images.txt must list exactly TEST_IMAGES, in order"
    );
}
