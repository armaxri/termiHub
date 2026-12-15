use proptest::prelude::*;

use super::*;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(4096))]

    /// Every spelling of a request is read by the pre-parsers as jsonrpsee
    /// reads it (#7665).
    #[test]
    fn pre_parsers_agree_with_jsonrpsee_on_rendered_requests(
        bytes in proptest::collection::vec(any::<u8>(), 0..64)
    ) {
        let line = render_request(&bytes);
        if let Err(disagreement) = check_request_line(&line) {
            prop_assert!(false, "{}", disagreement);
        }
    }

    /// Arbitrary text never panics a pre-parser.
    #[test]
    fn pre_parsers_never_panic_on_arbitrary_text(line in ".{0,200}") {
        let _ = check_request_line(&line);
    }
}
