//! The one way a user-ordered list is reordered (#7906): the shared
//! implementation lives in `termihub_core::util::reorder`, so the agent
//! orders its saved connections with the same code (#7977).

pub use termihub_core::util::reorder::reorder_by_ids;
