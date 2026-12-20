//! The review model for the page. Data crosses as JSON strings and index
//! arrays; the table itself never leaves WebAssembly.

use serde::Serialize;
use wasm_bindgen::prelude::*;

use crate::edit::{Edit, History, Scope};
use crate::records::{Filters, Order, Records};
use crate::table::Table;

#[wasm_bindgen]
pub fn vocabulary_json(bytes: &[u8]) -> Result<String, JsValue> {
    crate::table::vocabulary(bytes).map(|fields| json(&fields)).map_err(to_js)
}

#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen]
pub struct ReviewSession {
    records: Records,
    history: History,
}

#[derive(Serialize)]
struct CopyName<'a> {
    media: &'a str,
    name: String,
}

#[derive(Serialize)]
struct RecordView<'a> {
    index: usize,
    media: &'a str,
    name: &'a str,
    folder: &'a str,
    deployment: &'a str,
    datetime: &'a str,
    video: bool,
    species: Vec<&'a str>,
    individuals: Vec<&'a str>,
    pairs: &'a [crate::records::Pair],
    rating: Option<i8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    keywords: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<&'a str>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    description_conflict: bool,
    changed: bool,
}

#[wasm_bindgen]
impl ReviewSession {
    /// Read a table. `level` forces the deployment's path level (1-based);
    /// pass undefined to detect it.
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: &[u8], level: Option<i32>) -> Result<ReviewSession, JsValue> {
        let table = Table::parse(bytes).map_err(to_js)?;
        let records = Records::from_table(table, level).map_err(to_js)?;
        Ok(ReviewSession { records, history: History::default() })
    }

    pub fn issue_counts_json(&self) -> String {
        json(&self.records.issues.counts)
    }

    pub fn issue_preview_json(&self) -> String {
        json(self.records.issues.preview())
    }

    pub fn file_count(&self) -> usize {
        self.records.all.len()
    }

    pub fn row_count(&self) -> usize {
        self.records.table.rows.len()
    }

    pub fn deployment_source_json(&self) -> String {
        json(&self.records.deployment_source)
    }

    /// The files the filters keep, in `order` ("time", "deployment", "name").
    pub fn query(&self, filters_json: &str, order: &str) -> Result<Vec<u32>, JsValue> {
        let filters: Filters = serde_json::from_str(filters_json).map_err(to_js)?;
        let order: Order = serde_json::from_value(serde_json::Value::String(order.into())).map_err(to_js)?;
        Ok(self.records.query(&filters, order).into_iter().map(|i| i as u32).collect())
    }

    /// For each index, 1 if the filters still keep it: lets the page dim a file
    /// that an edit moved out of the filter without moving the grid.
    pub fn keeps(&self, indices: &[u32], filters_json: &str) -> Result<Vec<u8>, JsValue> {
        let filters: Filters = serde_json::from_str(filters_json).map_err(to_js)?;
        Ok(indices.iter().map(|&i| self.records.keeps(i as usize, &filters) as u8).collect())
    }

    pub fn counts_json(&self, filters_json: &str) -> Result<String, JsValue> {
        let filters: Filters = serde_json::from_str(filters_json).map_err(to_js)?;
        Ok(json(&self.records.counts(&filters)))
    }

    /// Baseline labels for a Waxbill handoff, aligned with records_json.
    pub fn original_labels_json(&self, indices: &[u32]) -> String {
        let labels: Vec<_> = indices.iter().filter_map(|&i| self.records.all.get(i as usize))
            .map(|r| serde_json::json!({
                "species": r.original.species(), "individuals": r.original.individuals(), "rating": r.original.rating
            })).collect();
        json(&labels)
    }

    /// Return only affected files, or a bounded preview of conflicts.
    pub fn removal_plan_json(&self, indices: &[u32], species: &str) -> String {
        let mut files = Vec::new();
        let mut blocked = Vec::new();
        let mut count = 0;
        for &i in indices {
            let Some(r) = self.records.all.get(i as usize) else {
                // Reject the whole batch if the selection is stale.
                return json(&serde_json::json!({"files": [], "blocked": [], "count": 0}));
            };
            if let Some(reason) = r.current.removal_conflict(species) {
                count += 1;
                if blocked.len() < 5 {
                    blocked.push((&r.media, reason));
                }
            } else if count == 0 && r.current.pairs.iter().any(|p| p.species == species) {
                files.push(&r.media);
            }
        }
        if count > 0 {
            files.clear();
        }
        json(&serde_json::json!({ "files": files, "blocked": blocked, "count": count }))
    }

    pub fn observations_json(&self, index: usize) -> String {
        let Some(record) = self.records.all.get(index) else {
            return "[]".to_owned();
        };
        match &record.current.observations {
            Some(rows) => json(rows),
            None => json(&self.records.original_observations(record)),
        }
    }

    pub fn records_json(&self, indices: &[u32]) -> String {
        let views: Vec<RecordView> = indices
            .iter()
            .filter_map(|&i| self.records.all.get(i as usize).map(|r| (i as usize, r)))
            .map(|(index, r)| RecordView {
                index,
                media: &r.media,
                name: &r.name,
                folder: &r.folder,
                deployment: &r.deployment,
                datetime: &r.datetime,
                video: r.video,
                species: r.current.species(),
                individuals: r.current.individuals(),
                pairs: &r.current.pairs,
                rating: r.current.rating,
                keywords: r.current.keywords.as_deref(),
                description: r.current.description.as_deref(),
                description_conflict: r.current.description_conflict,
                changed: r.changed(),
            })
            .collect();
        json(&views)
    }

    /// For copying files into one folder: each file's path and the name it
    /// gets there, from its tags as edited (copy_name.rs).
    pub fn copy_names_json(&self, indices: &[u32]) -> String {
        let names: Vec<CopyName> = indices
            .iter()
            .filter_map(|&i| self.records.all.get(i as usize))
            .map(|r| CopyName { media: &r.media, name: crate::copy_name::copy_name(r) })
            .collect();
        json(&names)
    }

    /// Values seen in the table, most used first: "species" or "individual".
    pub fn values_json(&self, field: &str) -> String {
        json(&self.records.values(field == "individual"))
    }

    pub fn paste_plan_json(&self, edit_json: &str) -> Result<String, JsValue> {
        let edit: Edit = serde_json::from_str(edit_json).map_err(to_js)?;
        self.records.paste_plan(&edit).map(|plan| json(&plan)).map_err(to_js)
    }

    /// Apply an edit (see `Edit` for the JSON shape). On error nothing changed;
    /// the message starts with a code such as `last-species:`.
    pub fn apply(&mut self, edit_json: &str) -> Result<(), JsValue> {
        let edit: Edit = serde_json::from_str(edit_json).map_err(to_js)?;
        self.records.apply(&mut self.history, edit).map_err(to_js)
    }

    pub fn undo(&mut self) -> bool {
        self.records.undo(&mut self.history)
    }

    pub fn edit_count(&self) -> usize {
        self.history.edits().len()
    }

    pub fn changed_count(&self) -> usize {
        self.records.changed_count()
    }

    /// The edits so far, to save and restore with `replay_json`.
    pub fn edits_json(&self) -> String {
        json(self.history.edits())
    }

    /// Reapply saved edits on this table; returns how many no longer applied.
    pub fn replay_json(&mut self, edits_json: &str) -> Result<usize, JsValue> {
        let edits: Vec<Edit> = serde_json::from_str(edits_json).map_err(to_js)?;
        Ok(self.records.replay(&edits, &mut self.history))
    }

    /// Every file's media path, in record order, as a JSON array.
    pub fn media_paths_json(&self) -> String {
        json(&self.records.all.iter().map(|r| r.media.as_str()).collect::<Vec<_>>())
    }

    /// Match every file's media path to the files of a folder upload (their
    /// `webkitRelativePath`s, as a JSON array). Returns, per file in record
    /// order, the picked index, -1 when no file has its name, or -2 when
    /// several tie and none is chosen.
    pub fn match_picked(&self, picked_json: &str) -> Result<Vec<i32>, JsValue> {
        let picked: Vec<String> = serde_json::from_str(picked_json).map_err(to_js)?;
        let paths: Vec<&str> = self.records.all.iter().map(|r| r.media.as_str()).collect();
        Ok(crate::media_path::match_paths(&paths, &picked)
            .into_iter()
            .map(|m| match m {
                crate::media_path::PathMatch::Matched { picked } => picked as i32,
                crate::media_path::PathMatch::Unmatched => -1,
                crate::media_path::PathMatch::Ambiguous => -2,
            })
            .collect())
    }

    /// The table to save: `{"scope":"all"}`, `{"scope":"changed"}` or
    /// `{"scope":"some","files":[indices]}`. UTF-8 with BOM.
    pub fn export(&self, scope_json: &str) -> Result<Vec<u8>, JsValue> {
        let scope: Scope = serde_json::from_str(scope_json).map_err(to_js)?;
        Ok(self.records.export(&scope).into_bytes())
    }
}

fn json<T: Serialize + ?Sized>(value: &T) -> String {
    serde_json::to_string(value).expect("serializable")
}

fn to_js(error: impl std::fmt::Display) -> JsValue {
    JsValue::from_str(&error.to_string())
}
