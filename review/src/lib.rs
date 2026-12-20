//! The review panel's model: a `tags.csv` read as one record per media file,
//! filtered with faceted counts, edited, and exported for `serval xmp write`.

#[path = "../../src/deploy_path.rs"]
mod deploy_path;
#[path = "../../src/serval_time.rs"]
mod serval_time;
pub mod annotation;
pub mod copy_name;
pub mod edit;
pub mod media_path;
pub mod records;
pub mod table;
#[cfg(target_arch = "wasm32")]
mod wasm;
