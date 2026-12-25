//! Static guard: user-facing backend messages call the password store "saved
//! passwords" (#8679).
//!
//! The frontend names the store one way, "saved passwords", and its catalog
//! test rejects the retired names (#8647). Backend messages reach the same
//! screens — the Services waiting reason, unlock and biometric errors, import
//! and restore errors, connection-form help — so this test rejects "credential
//! store" (and "credential storage") and "vault" in every string literal of
//! this crate and of `termihub-core` that can be shown to a user.
//!
//! The guard parses each source file with `syn` (no text grep) and skips what
//! never reaches a user:
//!
//! - comments and doc comments,
//! - `#[cfg(test)]` and `#[test]` items, and the `*_tests.rs` / `tests.rs` /
//!   `tests/` files they pull in,
//! - log and panic macros (`info!`, `warn!`, `debug!`, `error!`, `trace!`,
//!   `panic!`, `assert!`, …) and `.expect(…)` messages.
//!
//! Everything else counts: plain literals, `format!`/`anyhow!`/`bail!`
//! arguments, `.context(…)` text and `#[error("…")]` attributes. A literal that
//! has to keep a retired name goes in [`ALLOWED`] with the reason.

use std::path::{Path, PathBuf};

use syn::punctuated::Punctuated;
use syn::visit::Visit;

/// Literals that must keep a retired name: `(file, exact literal, why)`. The
/// file is relative to the repository root. Exact text, so a reworded
/// exception has to be looked at again.
/// Empty today: identifiers such as the export format id
/// `termihub-credential-vault` or the `credential-store-locked` event are one
/// word to the guard (see [`uses_retired_name`]), so they need no entry.
const ALLOWED: &[(&str, &str, &str)] = &[];

/// Whether `text` uses a retired name of the store. `-` and `_` join words,
/// so identifiers (`credential_store_status`, `credential-store-locked`,
/// `{VAULT_FORMAT_VERSION}`) are not prose.
fn uses_retired_name(text: &str) -> bool {
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !(c.is_alphanumeric() || c == '-' || c == '_'))
        .filter(|w| !w.is_empty())
        .collect();
    words.iter().any(|w| *w == "vault" || *w == "vaults")
        || words.windows(2).any(|pair| {
            pair[0] == "credential" && matches!(pair[1], "store" | "stores" | "storage")
        })
}

/// Macros whose text only reaches the log or a panic message.
const SILENT_MACROS: &[&str] = &[
    "trace",
    "debug",
    "info",
    "warn",
    "error",
    "event",
    "span",
    "trace_span",
    "debug_span",
    "info_span",
    "warn_span",
    "error_span",
    "panic",
    "unreachable",
    "todo",
    "unimplemented",
    "assert",
    "assert_eq",
    "assert_ne",
    "debug_assert",
    "debug_assert_eq",
    "debug_assert_ne",
];

/// Methods whose text argument only reaches a panic message.
const SILENT_METHODS: &[&str] = &["expect", "expect_err"];

/// Whether `attrs` compile the item only for tests.
fn test_only(attrs: &[syn::Attribute]) -> bool {
    attrs.iter().any(|attr| {
        let path = attr.path();
        if path.is_ident("test") {
            return true;
        }
        if !path.is_ident("cfg") {
            return false;
        }
        attr.parse_args::<syn::Meta>()
            .is_ok_and(|meta| meta.path().is_ident("test"))
    })
}

/// Collects the user-facing string literals of one file that use a retired
/// name.
struct Scan<'a> {
    file: &'a str,
    found: Vec<(String, String)>,
}

impl Scan<'_> {
    fn check(&mut self, lit: &syn::LitStr) {
        let value = lit.value();
        if uses_retired_name(&value) {
            self.found.push((self.file.to_string(), value));
        }
    }
}

impl<'ast> Visit<'ast> for Scan<'_> {
    fn visit_item(&mut self, item: &'ast syn::Item) {
        let attrs: &[syn::Attribute] = match item {
            syn::Item::Fn(i) => &i.attrs,
            syn::Item::Mod(i) => &i.attrs,
            syn::Item::Impl(i) => &i.attrs,
            syn::Item::Const(i) => &i.attrs,
            syn::Item::Static(i) => &i.attrs,
            syn::Item::Struct(i) => &i.attrs,
            syn::Item::Enum(i) => &i.attrs,
            syn::Item::Trait(i) => &i.attrs,
            syn::Item::Macro(i) => &i.attrs,
            syn::Item::Use(i) => &i.attrs,
            _ => &[],
        };
        if !test_only(attrs) {
            syn::visit::visit_item(self, item);
        }
    }

    fn visit_impl_item(&mut self, item: &'ast syn::ImplItem) {
        let attrs: &[syn::Attribute] = match item {
            syn::ImplItem::Fn(i) => &i.attrs,
            syn::ImplItem::Const(i) => &i.attrs,
            _ => &[],
        };
        if !test_only(attrs) {
            syn::visit::visit_impl_item(self, item);
        }
    }

    fn visit_attribute(&mut self, attr: &'ast syn::Attribute) {
        // Doc comments and other attributes are not shown; thiserror's
        // `#[error("…")]` is the error's Display text.
        if attr.path().is_ident("error") {
            if let Ok(args) =
                attr.parse_args_with(Punctuated::<syn::Expr, syn::Token![,]>::parse_terminated)
            {
                for expr in &args {
                    self.visit_expr(expr);
                }
            }
        }
    }

    fn visit_lit_str(&mut self, lit: &'ast syn::LitStr) {
        self.check(lit);
    }

    fn visit_expr_method_call(&mut self, call: &'ast syn::ExprMethodCall) {
        self.visit_expr(&call.receiver);
        if SILENT_METHODS.iter().any(|m| call.method == m) {
            return;
        }
        for arg in &call.args {
            self.visit_expr(arg);
        }
    }

    fn visit_macro(&mut self, mac: &'ast syn::Macro) {
        let name = mac
            .path
            .segments
            .last()
            .map(|s| s.ident.to_string())
            .unwrap_or_default();
        if SILENT_MACROS.contains(&name.as_str()) {
            return;
        }
        match mac.parse_body_with(Punctuated::<syn::Expr, syn::Token![,]>::parse_terminated) {
            // `concat!` pieces read as one text: a name can straddle two.
            Ok(args) if name == "concat" => {
                let joined: String = args
                    .iter()
                    .filter_map(|expr| match expr {
                        syn::Expr::Lit(syn::ExprLit {
                            lit: syn::Lit::Str(s),
                            ..
                        }) => Some(s.value()),
                        _ => None,
                    })
                    .collect();
                if uses_retired_name(&joined) {
                    self.found.push((self.file.to_string(), joined));
                }
            }
            Ok(args) => {
                for expr in &args {
                    self.visit_expr(expr);
                }
            }
            // A body that is not a list of expressions (a `macro_rules!`,
            // `json!`, …): read its string literals from the tokens, except
            // doc comments (`#[doc = "…"]`).
            Err(_) => {
                let text = mac.tokens.to_string();
                let pieces: Vec<&str> = text.split('"').collect();
                for pair in pieces.chunks(2).filter(|pair| pair.len() == 2) {
                    let (before, piece) = (pair[0], pair[1]);
                    if before.trim_end().ends_with("doc =") {
                        continue;
                    }
                    if uses_retired_name(piece) {
                        self.found.push((self.file.to_string(), piece.to_string()));
                    }
                }
            }
        }
    }
}

fn is_test_file(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    name == "tests.rs"
        || name.starts_with("tests_")
        || name.ends_with("_tests.rs")
        || name.ends_with("_test.rs")
        || path.components().any(|c| c.as_os_str() == "tests")
}

fn rust_sources(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("read {dir:?}: {e}"));
    for entry in entries {
        let path = entry.expect("dir entry").path();
        if path.is_dir() {
            rust_sources(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") && !is_test_file(&path) {
            out.push(path);
        }
    }
}

fn scan(file: &str, src: &str) -> Vec<(String, String)> {
    let parsed = syn::parse_file(src).unwrap_or_else(|e| panic!("parse {file}: {e}"));
    let mut scan = Scan {
        file,
        found: Vec::new(),
    };
    scan.visit_file(&parsed);
    scan.found
}

/// Every retired-name literal in the scanned trees, as `(file, literal)`.
fn scan_trees() -> Vec<(String, String)> {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let repo = manifest
        .parent()
        .and_then(Path::parent)
        .expect("app/src-tauri sits two levels below the repository root");
    let mut paths = Vec::new();
    for tree in ["app/src-tauri/src", "crates/core/src"] {
        rust_sources(&repo.join(tree), &mut paths);
    }
    paths.sort();
    assert!(
        paths.len() > 200,
        "scanned suspiciously few files: {}",
        paths.len()
    );
    paths
        .iter()
        .flat_map(|p| {
            let src = std::fs::read_to_string(p).unwrap_or_else(|e| panic!("read {p:?}: {e}"));
            let rel = p
                .strip_prefix(repo)
                .unwrap_or(p)
                .to_string_lossy()
                .replace('\\', "/");
            scan(&rel, &src)
        })
        .collect()
}

#[test]
fn user_facing_backend_messages_say_saved_passwords() {
    let offenders: Vec<String> = scan_trees()
        .into_iter()
        .filter(|(file, lit)| !ALLOWED.iter().any(|(f, l, _)| f == file && l == lit))
        .map(|(file, lit)| format!("{file}: {lit:?}"))
        .collect();
    assert!(
        offenders.is_empty(),
        "user-facing text names the store \"credential store\" or \"vault\"; say \"saved \
         passwords\" (docs/copy-style.md, Glossary), or \"termiHub (Master password)\" for \
         the master-password option. Log-only text belongs in a log macro; a literal that \
         must keep the name goes in ALLOWED with the reason (#8679):\n{}",
        offenders.join("\n")
    );
}

#[test]
fn keeps_each_exception_only_while_it_still_needs_one() {
    let found = scan_trees();
    for (file, lit, why) in ALLOWED {
        assert!(!why.is_empty(), "{file}: {lit:?} needs a reason");
        assert!(
            found.iter().any(|(f, l)| f == file && l == lit),
            "ALLOWED entry no longer matches a literal, remove it: {file}: {lit:?}"
        );
    }
}

#[test]
fn recognizes_the_retired_names() {
    assert!(uses_retired_name("Unlock the credential store first."));
    assert!(uses_retired_name("Credential storage"));
    assert!(uses_retired_name("your master-password vault"));
    assert!(uses_retired_name("Vaults"));
    assert!(!uses_retired_name("Unlock saved passwords first."));
    assert!(!uses_retired_name("Windows Credential Manager"));
    assert!(!uses_retired_name("credential_store_status"));
    assert!(!uses_retired_name("credential-store-locked"));
    assert!(!uses_retired_name("termihub-credential-vault"));
    assert!(!uses_retired_name("vaulted ceilings"));
}

#[test]
fn reads_only_text_a_user_can_see() {
    let found = scan(
        "fixture.rs",
        r##"
        /// Doc comments are skipped: the credential store.
        fn shown() -> anyhow::Result<()> {
            log::info!("Unlocking credential store");
            tracing::warn!(id = 1, "vault locked");
            let x: Option<u8> = None;
            x.expect("the vault must exist");
            let _ = "Unlock the credential store first.";
            let _ = concat!("in the credential ", "store chosen");
            anyhow::bail!("Could not read the vault: {}", 1)
        }

        #[derive(thiserror::Error, Debug)]
        enum E {
            #[error("the credential store is locked")]
            Locked,
        }

        some_union! {
            /// The native OS credential store.
            Keychain = "keychain",
            Other = "the vault",
        }

        #[cfg(test)]
        mod tests {
            fn t() { let _ = "credential store"; }
        }

        #[test]
        fn inline_test() { let _ = "vault"; }
        "##,
    );
    let texts: Vec<&str> = found.iter().map(|(_, l)| l.as_str()).collect();
    assert_eq!(
        texts,
        vec![
            "Unlock the credential store first.",
            "in the credential store chosen",
            "Could not read the vault: {}",
            "the credential store is locked",
            "the vault",
        ]
    );
}
