//! Edits to records, and the table they export to.
//!
//! The export must mean exactly what the user did when `serval xmp write` reads
//! it. For each file, xmp write makes each field exactly the table's value
//! (species and individuals collected over the file's rows), refuses a file
//! whose rows disagree on rating or datetime, and leaves a field alone when its
//! cells are empty: it never clears one. So a changed file is written as all of
//! its rows, never some, and an edit that would need a field cleared is refused.

use crate::annotation::PastePlan;

use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

use crate::records::{ATTRIBUTES, Labels, Observation, Pair, Records};
use crate::table::quote;

/// One user action. Files are named by their media path, so a saved list of
/// edits still applies after the table is read again.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Edit {
    Paste { files: Vec<String>, snapshot: Box<crate::annotation::Snapshot> },
    Keywords { files: Vec<String>, text: String },
    Attribute { files: Vec<String>, index: usize, source: Option<usize>, pair: Pair, field: String, value: String },
    Description { files: Vec<String>, text: String },
    Rating { files: Vec<String>, rating: i8 },
    AddSpecies { files: Vec<String>, species: String },
    RemoveSpecies { files: Vec<String>, species: String },
    RenameSpecies { files: Vec<String>, from: String, to: String },
    AddIndividual { files: Vec<String>, individual: String, species: Option<String> },
    RemoveIndividual { files: Vec<String>, individual: String },
}

// Imported project-specific values may be retained or removed, never invented.
fn valid_choices(value: &str, previous: &str, allowed: &[&str]) -> bool {
    let mut seen = Vec::new();
    for item in value.split('|') {
        if item.is_empty() || seen.contains(&item)
            || !(allowed.iter().any(|v| v.eq_ignore_ascii_case(item)) || previous.split('|').any(|old| old.trim() == item))
        {
            return false;
        }
        seen.push(item);
    }
    true
}

pub(crate) fn validate_attribute(field: &str, value: &str, previous: &str) -> Result<()> {
    if !value.is_empty() {
        match field {
            "behavior" => {
                let mut seen = std::collections::HashSet::new();
                for item in value.split('|').map(str::trim) {
                    if item.is_empty() || !seen.insert(item.to_ascii_lowercase()) {
                        bail!("bad-behavior: empty or duplicate behavior");
                    }
                }
            }
            "count" if !value.bytes().all(|b| b.is_ascii_digit()) || !matches!(value.parse::<u32>(), Ok(1..)) => bail!("bad-count: expected a positive integer"),
            "sex" if !valid_choices(value, previous, &["female", "male"]) => bail!("bad-sex"),
            "life_stage" if !valid_choices(value, previous, &["adult", "subadult", "juvenile"]) => bail!("bad-stage"),
            _ => {}
        }
    }
    Ok(())
}

impl Labels {
    pub fn removal_conflict(&self, species: &str) -> Option<&'static str> {
        let names = self.species();
        if !names.contains(&species) {
            return None;
        }
        if names.len() == 1 {
            return Some("last-species: xmp write cannot remove a file's last species");
        }
        if self.pairs.iter().any(|p| !p.individual.is_empty())
            && !self.pairs.iter().any(|p| p.species != species && !p.individual.is_empty())
        {
            return Some("last-individual: this would remove the file's last individual, which xmp write cannot do");
        }
        None
    }
}

impl Edit {
    fn files(&self) -> &[String] {
        match self {
            Edit::Paste { files, .. } | Edit::Keywords { files, .. } | Edit::Attribute { files, .. } | Edit::Description { files, .. }
            | Edit::Rating { files, .. }
            | Edit::AddSpecies { files, .. }
            | Edit::RemoveSpecies { files, .. }
            | Edit::RenameSpecies { files, .. }
            | Edit::AddIndividual { files, .. }
            | Edit::RemoveIndividual { files, .. } => files,
        }
    }

    /// The labels after this edit. Errors start with a code the page translates.
    fn apply(&self, labels: &Labels, original_pairs: &[Pair], original: impl Fn() -> Vec<Observation>) -> Result<Labels> {
        let mut next = labels.clone();
        if let Edit::Paste { snapshot, .. } = self {
            snapshot.paste(&mut next, &original)?;
            if next.observations.is_some() && next.pairs == original_pairs && next.observations.as_deref() == Some(&original()) {
                next.observations = None;
            }
            return Ok(next);
        }
        let changes_rows = !matches!(self, Edit::Keywords { .. } | Edit::Description { .. } | Edit::Rating { .. });
        if changes_rows && next.observations.is_none() {
            next.observations = Some(original());
        }
        let pairs = &mut next.pairs;
        let value = |text: &str| -> Result<String> {
            let text = text.trim();
            if text.is_empty() {
                bail!("empty-value: a name cannot be empty");
            }
            Ok(text.to_string())
        };
        match self {
            Edit::Paste { .. } => unreachable!(),
            Edit::Keywords { text, .. } => {
                next.keywords = (!text.trim().is_empty()).then(|| text.trim().into());
            }
            Edit::Attribute { index, source, pair, field, value, .. } => {
                let row = next.observations.as_mut().and_then(|rows| rows.get_mut(*index))
                    .filter(|row| row.source == *source && row.pair == *pair && !pair.species.is_empty())
                    .ok_or_else(|| anyhow::anyhow!("missing-observation"))?;
                let column = ATTRIBUTES.iter().position(|&name| name == field)
                    .ok_or_else(|| anyhow::anyhow!("bad-attribute"))?;
                let value = value.trim();
                validate_attribute(field, value, &row.values[column])?;
                row.values[column] = value.to_string();
            }
            Edit::Description { text, .. } => {
                next.description = (!text.trim().is_empty()).then(|| text.as_str().into());
                next.description_conflict = false;
            }
            Edit::Rating { rating, .. } => {
                if !(-1..=5).contains(rating) {
                    bail!("bad-rating: {rating} is not from -1 to 5");
                }
                next.rating = Some(*rating);
            }
            Edit::AddSpecies { species, .. } => {
                let species = value(species)?;
                if !labels.species().contains(&species.as_str()) {
                    if labels.species().is_empty() {
                        // Individuals of a file without species attach to the new one.
                        update_pairs(pairs, next.observations.as_mut().unwrap(), |pair| pair.species = species.clone());
                    }
                    if !pairs.iter().any(|pair| pair.species == species) {
                        pairs.push(Pair { species, individual: String::new() });
                    }
                }
            }
            Edit::RemoveSpecies { species, .. } => {
                if let Some(reason) = labels.removal_conflict(species) {
                    bail!("{reason}");
                }
                pairs.retain(|pair| &pair.species != species);
            }
            Edit::RenameSpecies { from, to, .. } => {
                let to = value(to)?;
                update_pairs(pairs, next.observations.as_mut().unwrap(), |pair| {
                    if &pair.species == from {
                        pair.species = to.clone();
                    }
                });
                dedupe(pairs);
            }
            Edit::AddIndividual { individual, species, .. } => {
                let individual = value(individual)?;
                let names = labels.species();
                let species = match species {
                    Some(species) => species.clone(),
                    None if names.len() <= 1 => names.first().copied().unwrap_or("").to_string(),
                    None => bail!("which-species: the file has several species; say which one this individual is"),
                };
                if !pairs.iter().any(|pair| pair.species == species && pair.individual == individual) {
                    let empty = |pair: &Pair| pair.species == species && pair.individual.is_empty();
                    if pairs.iter().any(empty) {
                        update_pairs(pairs, next.observations.as_mut().unwrap(), |pair| {
                            if empty(pair) {
                                pair.individual = individual.clone();
                            }
                        });
                    } else {
                        pairs.push(Pair { species, individual });
                    }
                }
            }
            Edit::RemoveIndividual { individual, .. } => {
                if labels.individuals().contains(&individual.as_str()) {
                    if labels.individuals().len() == 1 {
                        bail!("last-individual: xmp write cannot remove a file's last individual");
                    }
                    let species: Vec<String> =
                        labels.species().into_iter().map(str::to_string).collect();
                    // Removing the only ID for a species keeps its observations.
                    for row in next.observations.as_mut().unwrap() {
                        if &row.pair.individual == individual && !pairs.iter().any(|p|
                            p.species == row.pair.species && &p.individual != individual) {
                            row.pair.individual.clear();
                        }
                    }
                    pairs.retain(|pair| &pair.individual != individual);
                    // A species keeps its row when its last individual goes.
                    for name in species {
                        if !pairs.iter().any(|pair| pair.species == name) {
                            pairs.push(Pair { species: name, individual: String::new() });
                        }
                    }
                }
            }
        }
        if changes_rows {
            let rows = next.observations.as_mut().unwrap();
            rows.retain(|row| pairs.contains(&row.pair));
            for pair in pairs.iter() {
                if !rows.iter().any(|row| &row.pair == pair) {
                    rows.push(Observation { source: None, pair: pair.clone(), values: Default::default() });
                }
            }
            if pairs == original_pairs && *rows == original() {
                next.observations = None;
            }
        }
        Ok(next)
    }
}

fn update_pairs(pairs: &mut [Pair], rows: &mut [Observation], change: impl Fn(&mut Pair)) {
    for pair in pairs.iter_mut().chain(rows.iter_mut().map(|row| &mut row.pair)) {
        change(pair);
    }
}

fn dedupe(pairs: &mut Vec<Pair>) {
    let mut seen = Vec::new();
    pairs.retain(|pair| {
        let new = !seen.contains(pair);
        if new {
            seen.push(pair.clone());
        }
        new
    });
}

/// Which rows an export holds.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "lowercase", tag = "scope", content = "files")]
pub enum Scope {
    /// The whole table, changed files rewritten.
    All,
    /// Only changed files: every row of each, so xmp write sees each file whole.
    Changed,
    /// These records (indices), changed or not, e.g. for `serval extract`.
    Some(Vec<usize>),
    /// Waxbill never receives local notes.
    Writeback(Vec<usize>),
}

/// The edits applied so far, kept so they can be undone and saved.
#[derive(Default)]
pub struct History {
    edits: Vec<Edit>,
}

impl History {
    pub fn edits(&self) -> &[Edit] {
        &self.edits
    }
}

impl Records {
    pub fn apply(&mut self, history: &mut History, edit: Edit) -> Result<()> {
        if self.apply_one(&edit)? {
            history.edits.push(edit);
        }
        Ok(())
    }

    pub fn paste_plan(&self, edit: &Edit) -> Result<PastePlan> {
        if !matches!(edit, Edit::Paste { .. }) { bail!("expected paste"); }
        let mut plan = PastePlan::default();
        for (i, next) in self.updates(edit)? {
            let record = &self.all[i];
            plan.compare(&record.current, &next, || self.original_observations(record));
        }
        Ok(plan)
    }

    // Both preview and commit validate the whole batch before touching a record.
    fn updates(&self, edit: &Edit) -> Result<Vec<(usize, Labels)>> {
        if let Edit::Paste { snapshot, .. } = edit {
            snapshot.validate_choices(self)?;
        }
        let mut updates = Vec::with_capacity(edit.files().len());
        for file in edit.files() {
            let Some(&i) = self.by_media.get(file.as_str()) else {
                bail!("unknown-file: {file} is not in the table");
            };
            let record = &self.all[i];
            let next = edit.apply(&record.current, &record.original.pairs, || self.original_observations(record))
                .map_err(|error| anyhow::anyhow!("{error} ({file})"))?;
            if !record.current.same_as(&next) { updates.push((i, next)); }
        }
        Ok(updates)
    }

    fn apply_one(&mut self, edit: &Edit) -> Result<bool> {
        let updates = self.updates(edit)?;
        let changed = !updates.is_empty();
        for (i, next) in updates { self.all[i].set_current(next); }
        Ok(changed)
    }

    /// Undo the last edit: the labels are rebuilt from the table plus the rest.
    pub fn undo(&mut self, history: &mut History) -> bool {
        if history.edits.pop().is_none() {
            return false;
        }
        self.replay(&history.edits.clone(), history);
        true
    }

    /// Start from the table again and apply `edits`; ones that no longer apply
    /// (the table changed) are dropped. Returns how many were dropped.
    pub fn replay(&mut self, edits: &[Edit], history: &mut History) -> usize {
        for record in &mut self.all {
            record.set_current(record.original.clone());
        }
        history.edits.clear();
        let mut dropped = 0;
        for edit in edits {
            match self.apply_one(edit) {
                Ok(true) => history.edits.push(edit.clone()),
                Ok(false) => {},
                Err(_) => dropped += 1,
            }
        }
        dropped
    }

    /// The table to export, as text (UTF-8 with BOM).
    pub fn export(&self, scope: &Scope) -> String {
        let table = &self.table;
        let columns = &self.columns;
        let wanted: Option<Vec<bool>> = match scope {
            Scope::All => None,
            Scope::Changed => Some(self.all.iter().map(|record| record.changed()).collect()),
            Scope::Some(indices) | Scope::Writeback(indices) => {
                let mut keep = vec![false; self.all.len()];
                for &i in indices {
                    if let Some(slot) = keep.get_mut(i) {
                        *slot = true;
                    }
                }
                Some(keep)
            }
        };
        let included = |record: usize| wanted.as_ref().is_none_or(|keep| keep[record]);

        // A field the table has no column for gets one, if an edit needs it.
        let changed: Vec<usize> =
            (0..self.all.len()).filter(|&i| included(i) && self.all[i].changed()).collect();
        let need_individual = columns.individual.is_none()
            && changed.iter().any(|&i| !self.all[i].current.individuals().is_empty());
        let need_rating = columns.rating.is_none()
            && changed.iter().any(|&i| self.all[i].current.rating != self.all[i].original.rating);
        let mut added: Vec<&str> = Vec::new();
        let writeback = matches!(scope, Scope::Writeback(_));
        let need_species = columns.species.is_none() && changed.iter().any(|&i| {
            let r = &self.all[i];
            r.current.pairs != r.original.pairs || r.current.rating != r.original.rating
        });
        if need_species {
            added.push("species");
        }
        if need_individual {
            added.push("individual");
        }
        if need_rating {
            added.push("rating");
        }
        let description_at = columns.description.or_else(|| {
            if writeback || !changed.iter().any(|&i| self.all[i].current.description.is_some()) {
                return None;
            }
            added.push("description");
            Some(table.header.len() + added.len() - 1)
        });
        let keywords_at = columns.keywords.or_else(|| {
            if writeback || !changed.iter().any(|&i| self.all[i].current.keywords.is_some()) { return None; }
            added.push("keywords");
            Some(table.header.len() + added.len() - 1)
        });
        let mut attributes = columns.attributes;
        if !writeback {
            for (i, col) in attributes.iter_mut().enumerate() {
                if col.is_none() && changed.iter().any(|&r| self.all[r].current.observations.iter()
                    .flatten().any(|row| !row.values[i].is_empty())) {
                    *col = Some(table.header.len() + added.len());
                    added.push(ATTRIBUTES[i]);
                }
            }
        }
        let width = table.header.len();
        let species_at = columns.species.unwrap_or(width);
        let individual_at = columns.individual.or(need_individual.then_some(width + need_species as usize));
        let rating_at = columns.rating.or(need_rating.then_some(width + need_species as usize + need_individual as usize));

        let hide_csv_fields = writeback && (columns.keywords.is_some() || columns.description.is_some() || attributes.iter().any(Option::is_some));
        let encode = |cells: &[String]| cells.iter().enumerate()
            .filter(|(i, _)| !hide_csv_fields || table.header.get(*i).is_none_or(|name| name != "description" && name != "keywords" && !ATTRIBUTES.contains(&name.as_str())))
            .map(|(_, cell)| quote(cell)).collect::<Vec<_>>().join(",");
        let mut lines = Vec::new();
        for (row, &r) in self.row_record.iter().enumerate() {
            let Some(r) = r else {
                if wanted.is_none() {
                    let mut line = table.rows[row].raw.clone();
                    line.push_str(&",".repeat(added.len()));
                    lines.push(line);
                }
                continue;
            };
            if !included(r) {
                continue;
            }
            let record = &self.all[r];
            if !record.changed() && !hide_csv_fields {
                let mut line = table.rows[row].raw.clone();
                line.push_str(&",".repeat(added.len()));
                lines.push(line);
                continue;
            }
            let patch = |cells: &mut Vec<String>| {
                cells.resize(width + added.len(), String::new());
                if let Some(c) = keywords_at && record.current.keywords != record.original.keywords {
                    cells[c] = record.current.keywords.as_deref().unwrap_or_default().to_owned();
                }
                if let Some(c) = description_at
                    && (record.current.description != record.original.description
                        || record.current.description_conflict != record.original.description_conflict)
                {
                    cells[c] = record.current.description.as_deref().unwrap_or_default().to_string();
                }
                if let Some(c) = rating_at
                    && record.current.rating != record.original.rating
                {
                    cells[c] = record.current.rating.map(|r| r.to_string()).unwrap_or_default();
                }
            };
            let set_attributes = |cells: &mut [String], observation: &Observation| {
                for (column, value) in attributes.iter().zip(&observation.values) {
                    if let Some(c) = column {
                        cells[*c].clone_from(value);
                    }
                }
            };
            // Preserve interleaved source rows for field-only edits.
            let observations = record.current.observations.as_deref().unwrap_or_default();
            if observations.is_empty() || (record.current.pairs == record.original.pairs
                && observations.iter().all(|o| o.source.is_some_and(|r|
                    table.cell(r, columns.species) == o.pair.species &&
                    table.cell(r, columns.individual) == o.pair.individual))
                && (observations.len() == record.rows.len()
                    || observations.len() == self.original_observations(record).len())) {
                let mut cells = table.rows[row].cells.clone();
                patch(&mut cells);
                if let Some(o) = observations.iter().find(|o| o.source == Some(row)) {
                    set_attributes(&mut cells, o);
                }
                lines.push(encode(&cells));
                continue;
            }
            if row != record.rows[0] {
                continue;
            }
            // The file's first row is the template for what belongs to the file.
            let mut template = table.rows[row].cells.clone();
            template.resize(width + added.len(), String::new());
            let first_nonempty = |column: Option<usize>| {
                record
                    .rows
                    .iter()
                    .map(|&r| table.cell(r, column))
                    .find(|v| !v.is_empty())
                    .unwrap_or("")
                    .to_string()
            };
            if let Some(column) = columns.datetime {
                template[column] = first_nonempty(Some(column));
            }
            if let Some(column) = rating_at {
                template[column] = first_nonempty(columns.rating);
            }
            if let Some(c) = keywords_at {
                template[c] = record.current.keywords.as_deref().unwrap_or_default().to_owned();
            }
            if let Some(column) = description_at {
                template[column] = if record.current.description_conflict { String::new() }
                    else { record.current.description.as_deref().unwrap_or_default().to_string() };
            }
            for pair in &record.current.pairs {
                for observation in observations.iter().filter(|o| &o.pair == pair) {
                    let mut cells = match observation.source {
                        Some(row) => table.rows[row].cells.clone(),
                        None => {
                            let mut row = template.clone();
                            for &column in &columns.observation {
                                row[column].clear();
                            }
                            row
                        }
                    };
                    patch(&mut cells);
                    set_attributes(&mut cells, observation);
                    if columns.species.is_some() || need_species {
                        cells[species_at] = pair.species.clone();
                    }
                    if let Some(column) = individual_at {
                        cells[column] = pair.individual.clone();
                    }
                    lines.push(encode(&cells));
                }
            }
        }
        if hide_csv_fields {
            let mut header = table.header.clone();
            header.extend(added.iter().map(|name| name.to_string()));
            return format!("\u{feff}{}\n{}\n", encode(&header), lines.join("\n"));
        }
        table.write(&added, lines)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::{Filters, Order};
    use crate::table::Table;

    const TAGS: &str = "\u{feff}path,filename,species,individual,count,sex,rating,datetime\r\n\
        /d/DQ01/a.jpg.xmp,a.jpg.xmp,Snow leopard,SL01,1,Male,5,2024-05-15 10:46:46\r\n\
        /d/DQ01/a.jpg.xmp,a.jpg.xmp,Blue sheep,\"\",12,\"\",5,2024-05-15 10:46:46\r\n\
        /d/DQ02/b.jpg.xmp,b.jpg.xmp,Snow leopard,\"\",\"\",\"\",\"\",2024-05-16 01:00:00\r\n\
        /d/DQ02/c.jpg.xmp,c.jpg.xmp,Pika spp.,\"\",\"\",\"\",3,2024-05-17 01:00:00\r\n";

    fn load(text: &str) -> (Records, History) {
        (Records::from_table(Table::parse(text.as_bytes()).unwrap(), None).unwrap(), History::default())
    }

    fn file(records: &Records, name: &str) -> String {
        records.all.iter().find(|r| r.name == name).unwrap().media.clone()
    }

    fn rows(text: &str) -> Vec<&str> {
        text.trim_start_matches('\u{feff}').lines().skip(1).collect()
    }

    fn attribute(r: &Records, index: usize, field: &str, value: &str) -> Edit {
        let record = &r.all[0];
        let rows = record.current.observations.clone().unwrap_or_else(|| r.original_observations(record));
        Edit::Attribute {
            files: vec![record.media.clone()], index, source: rows[index].source,
            pair: rows[index].pair.clone(), field: field.into(), value: value.into(),
        }
    }

    #[test]
    fn attributes_address_one_row_and_follow_label_edits() {
        let text = "path,species,count,sex,custom\n/a.jpg,Fox,1,Female,a\n/b.jpg,Cat,,,b\n/a.jpg,Fox,2,,c\n";
        let (mut r, mut h) = load(text);
        for (field, value) in [("count", "3"), ("sex", "male"), ("life_stage", "juvenile"), ("behavior", "running|feeding")] {
            r.apply(&mut h, attribute(&r, 1, field, value)).unwrap();
        }
        let csv = r.export(&Scope::All);
        assert_eq!(rows(&csv), ["/a.jpg,Fox,1,Female,a,,", "/b.jpg,Cat,,,b,,", "/a.jpg,Fox,3,male,c,juvenile,running|feeding"]);
        let a = file(&r, "a.jpg");
        r.apply(&mut h, Edit::RenameSpecies { files: vec![a], from: "Fox".into(), to: "Hare".into() }).unwrap();
        assert_eq!(rows(&r.export(&Scope::Changed))[1], "/a.jpg,Hare,3,male,c,juvenile,running|feeding");
        assert_eq!(rows(&r.export(&Scope::Writeback(vec![0]))), ["/a.jpg,Hare,a", "/a.jpg,Hare,c"]);
        assert!(r.undo(&mut h));
        assert_eq!(r.export(&Scope::All), csv);
        let (again, _) = load(&csv);
        assert_eq!(again.original_observations(&again.all[0])[1].values, ["3", "male", "juvenile", "running|feeding"]);
    }

    #[test]
    fn multiple_values_stay_on_one_species_row() {
        let (mut r, mut h) = load("path,species,count,sex,life_stage\n/a.jpg,Fox,2,female,adult\n");
        for (field, value) in [("sex", "female|male"), ("life_stage", "adult|juvenile")] {
            r.apply(&mut h, attribute(&r, 0, field, value)).unwrap();
        }
        let csv = r.export(&Scope::Changed);
        assert_eq!(rows(&csv), ["/a.jpg,Fox,2,female|male,adult|juvenile"]);
        let (again, _) = load(&csv);
        assert_eq!(again.original_observations(&again.all[0])[0].values[2], "adult|juvenile");
        for (field, value) in [("sex", "male|male"), ("sex", "male|"), ("life_stage", "adult|old")] {
            assert!(r.apply(&mut h, attribute(&r, 0, field, value)).is_err());
        }
        assert!(r.undo(&mut h));
        assert_eq!(rows(&r.export(&Scope::Changed)), ["/a.jpg,Fox,2,female|male,adult"]);
        r.apply(&mut h, attribute(&r, 0, "sex", "")).unwrap();
        assert_eq!(rows(&r.export(&Scope::Changed)), ["/a.jpg,Fox,2,,adult"]);
    }

    #[test]
    fn new_species_starts_blank_and_invalid_attributes_are_atomic() {
        let (mut r, mut h) = load("path,species,count,sex,life_stage,behavior\n/a.jpg,Fox,2,female,adult,feeding\n");
        for (field, value) in [("behavior", "Walking|walking"), ("behavior", "walking| |feeding"), ("count", "0"), ("count", "1.5"), ("sex", "other"), ("life_stage", "old")] {
            assert!(r.apply(&mut h, attribute(&r, 0, field, value)).is_err());
        }
        assert_eq!(r.changed_count(), 0);
        r.apply(&mut h, attribute(&r, 0, "sex", "")).unwrap();
        r.apply(&mut h, attribute(&r, 0, "sex", "female")).unwrap();
        assert_eq!(r.changed_count(), 0);
        r.apply(&mut h, Edit::AddSpecies { files: vec![file(&r, "a.jpg")], species: "Hare".into() }).unwrap();
        r.apply(&mut h, attribute(&r, 1, "count", "4")).unwrap();
        assert_eq!(rows(&r.export(&Scope::Changed))[1], "/a.jpg,Hare,4,,,");
    }

    #[test]
    fn description_roundtrip_and_writeback() {
        let (mut r, mut h) = load(TAGS);
        let a = file(&r, "a.jpg");
        let note = "  母兽, \"SL01\"\n00:13  ";
        r.apply(&mut h, Edit::Description { files: vec![a.clone()], text: note.into() }).unwrap();
        assert_eq!(r.changed_count(), 1);
        let csv = r.export(&Scope::Changed);
        let (again, _) = load(&csv);
        assert_eq!(again.all[0].current.description.as_deref(), Some(note));
        assert_eq!(again.table.rows.len(), 2);
        assert!(again.table.rows.iter().all(|row| row.cells.last().unwrap() == note));
        r.apply(&mut h, Edit::Rating { files: vec![a], rating: 4 }).unwrap();
        let payload = r.export(&Scope::Writeback(vec![0]));
        assert!(!payload.contains("description") && !payload.contains("母兽"));
        assert_eq!(rows(&payload).len(), 2);
        assert!(r.undo(&mut h));
        assert_eq!(r.export(&Scope::Changed), csv);
        assert!(r.undo(&mut h));
        assert_eq!(r.export(&Scope::All), TAGS);
    }

    #[test]
    fn writeback_omits_even_duplicate_description_columns() {
        let (r, _) = load("path,species,description,description\n/a.jpg,Fox,one,two\n");
        assert_eq!(rows(&r.export(&Scope::Writeback(vec![0]))), ["/a.jpg,Fox"]);
    }

    #[test]
    fn conflicting_descriptions_survive_other_edits_and_undo() {
        let text = "path,species,description,rating\n/a.jpg,Fox,one,2\n/b.jpg,Fox,,3\n/a.jpg,Fox,two,2\n";
        let (mut r, mut h) = load(text);
        let files = vec![file(&r, "a.jpg")];
        assert!(r.all[0].current.description_conflict);
        r.apply(&mut h, Edit::Rating { files: files.clone(), rating: 5 }).unwrap();
        let payload = r.export(&Scope::Writeback(vec![0]));
        assert!(!payload.contains("one") && !payload.contains("two"));
        assert_eq!(rows(&payload), ["/a.jpg,Fox,5", "/a.jpg,Fox,5"]);
        assert!(r.export(&Scope::All).contains("two,5"));
        r.undo(&mut h);
        r.apply(&mut h, Edit::Description { files, text: String::new() }).unwrap();
        assert_eq!(rows(&r.export(&Scope::All)), ["/a.jpg,Fox,,2", "/b.jpg,Fox,,3", "/a.jpg,Fox,,2"]);
        assert!(r.undo(&mut h));
        assert_eq!(r.export(&Scope::All).trim_start_matches('\u{feff}'), text);
    }

    #[test]
    fn untouched_table_exports_byte_for_byte() {
        let (r, _) = load(TAGS);
        assert_eq!(r.export(&Scope::All), TAGS);
        assert_eq!(rows(&r.export(&Scope::Changed)), Vec::<&str>::new());
    }

    #[test]
    fn rows_sharing_a_pair_keep_their_own_observations() {
        // Two observations of one species with no individual (a male and a
        // female): rating the file must not fold them into one row.
        let text = "path,species,individual,count,sex,rating\r\n\
            /d/a.jpg,Fox,,2,Male,3\r\n\
            /d/a.jpg,Fox,,5,Female,3\r\n";
        let (mut r, mut h) = load(text);
        let a = file(&r, "a.jpg");
        r.apply(&mut h, Edit::Rating { files: vec![a.clone()], rating: 4 }).unwrap();
        assert_eq!(rows(&r.export(&Scope::Changed)), ["/d/a.jpg,Fox,,2,Male,4", "/d/a.jpg,Fox,,5,Female,4"]);
        // Adding a species keeps both and adds one row for the new pair.
        r.apply(&mut h, Edit::AddSpecies { files: vec![a], species: "Pika".into() }).unwrap();
        assert_eq!(
            rows(&r.export(&Scope::Changed)),
            ["/d/a.jpg,Fox,,2,Male,4", "/d/a.jpg,Fox,,5,Female,4", "/d/a.jpg,Pika,,,,4"]
        );
    }

    #[test]
    fn changed_export_has_every_row_of_a_changed_file() {
        // Rating a two-species file: exporting only one row would let xmp write
        // drop the other species, so both rows go out.
        let (mut r, mut h) = load(TAGS);
        let a = file(&r, "a.jpg");
        r.apply(&mut h, Edit::Rating { files: vec![a], rating: 4 }).unwrap();
        assert_eq!(r.changed_count(), 1);
        let out = r.export(&Scope::Changed);
        assert_eq!(
            rows(&out),
            [
                "/d/DQ01/a.jpg.xmp,a.jpg.xmp,Snow leopard,SL01,1,Male,4,2024-05-15 10:46:46",
                "/d/DQ01/a.jpg.xmp,a.jpg.xmp,Blue sheep,,12,,4,2024-05-15 10:46:46",
            ]
        );
        // The whole table: unchanged rows as read, the changed file in place.
        let all = r.export(&Scope::All);
        let all_rows = rows(&all);
        assert_eq!(all_rows.len(), 4);
        assert!(all_rows[2].starts_with("/d/DQ02/b.jpg.xmp,b.jpg.xmp,Snow leopard,\"\""));
        assert!(all.starts_with('\u{feff}') && all.contains("\r\n"));
    }

    #[test]
    fn species_edits_keep_individuals_and_observations() {
        let (mut r, mut h) = load(TAGS);
        let a = file(&r, "a.jpg");
        r.apply(&mut h, Edit::RenameSpecies { files: vec![a.clone()], from: "Snow leopard".into(), to: "Leopard".into() }).unwrap();
        r.apply(&mut h, Edit::AddSpecies { files: vec![a.clone()], species: "Red fox".into() }).unwrap();
        let out = r.export(&Scope::Changed);
        assert_eq!(
            rows(&out),
            [
                // Renaming the tag preserves the source observation.
                "/d/DQ01/a.jpg.xmp,a.jpg.xmp,Leopard,SL01,1,Male,5,2024-05-15 10:46:46",
                "/d/DQ01/a.jpg.xmp,a.jpg.xmp,Blue sheep,,12,,5,2024-05-15 10:46:46",
                "/d/DQ01/a.jpg.xmp,a.jpg.xmp,Red fox,,,,5,2024-05-15 10:46:46",
            ]
        );
    }

    #[test]
    fn rename_merges_labels_and_preserves_each_observation() {
        let text = "path,species,individual,count,sex,bodypart,note\n/a.jpg,Fox,F,1,Male,head,a\n/a.jpg,Hare,F,3,Female,tail,b\n/a.jpg,Hare,,2,,foot,c\n/a.jpg,Cat,C,4,,back,d\n";
        let (mut r, mut h) = load(text);
        r.apply(&mut h, Edit::RenameSpecies { files: vec![file(&r, "a.jpg")], from: "Fox".into(), to: "Hare".into() }).unwrap();
        assert_eq!(r.all[0].current.species(), ["Hare", "Cat"]);
        assert_eq!(rows(&r.export(&Scope::Changed)), rows(&text.replace("Fox", "Hare")));
        assert!(r.undo(&mut h));
        assert_eq!(r.changed_count(), 0);
    }

    #[test]
    fn assigning_an_individual_after_rename_keeps_observation_rows() {
        let text = "path,species,individual,count,sex,custom,deployment,datetime\n/a.jpg,Other,O,,Male,other,D1,2024-01-01 12:00:00\n/a.jpg,Fox,,3,Female,first,D2,\n/a.jpg,Fox,,1,Male,second,D3,2024-01-02 14:55:01\n";
        let (mut r, mut h) = load(text);
        let a = file(&r, "a.jpg");
        r.apply(&mut h, Edit::RenameSpecies { files: vec![a.clone()], from: "Fox".into(), to: "Hare".into() }).unwrap();
        r.apply(&mut h, Edit::AddIndividual { files: vec![a], individual: "H1".into(), species: Some("Hare".into()) }).unwrap();
        assert_eq!(rows(&r.export(&Scope::Changed)), rows(&text.replace("Fox,,", "Hare,H1,")));
    }

    #[test]
    fn individuals_attach_to_the_only_species_or_must_say_which() {
        let (mut r, mut h) = load(TAGS);
        let (a, b) = (file(&r, "a.jpg"), file(&r, "b.jpg"));
        r.apply(&mut h, Edit::AddIndividual { files: vec![b.clone()], individual: "SL02".into(), species: None }).unwrap();
        let error = r
            .apply(&mut h, Edit::AddIndividual { files: vec![a.clone()], individual: "X".into(), species: None })
            .unwrap_err();
        assert!(error.to_string().starts_with("which-species:"));
        r.apply(&mut h, Edit::AddIndividual { files: vec![a], individual: "SL03".into(), species: Some("Snow leopard".into()) }).unwrap();
        let out = r.export(&Scope::Changed);
        assert_eq!(
            rows(&out),
            [
                "/d/DQ01/a.jpg.xmp,a.jpg.xmp,Snow leopard,SL01,1,Male,5,2024-05-15 10:46:46",
                "/d/DQ01/a.jpg.xmp,a.jpg.xmp,Blue sheep,,12,,5,2024-05-15 10:46:46",
                "/d/DQ01/a.jpg.xmp,a.jpg.xmp,Snow leopard,SL03,,,5,2024-05-15 10:46:46",
                // b's empty rating cell stays empty: xmp write leaves it alone.
                "/d/DQ02/b.jpg.xmp,b.jpg.xmp,Snow leopard,SL02,,,,2024-05-16 01:00:00",
            ]
        );
    }

    #[test]
    fn edits_xmp_write_cannot_express_are_refused_whole() {
        let (mut r, mut h) = load(TAGS);
        let (a, b) = (file(&r, "a.jpg"), file(&r, "b.jpg"));
        let error = r.apply(&mut h, Edit::RemoveSpecies { files: vec![b.clone()], species: "Snow leopard".into() }).unwrap_err();
        assert!(error.to_string().starts_with("last-species:"));
        // b takes an individual, a (two species) cannot say which: neither changes.
        let error = r
            .apply(&mut h, Edit::AddIndividual { files: vec![b, a.clone()], individual: "X".into(), species: None })
            .unwrap_err();
        assert!(error.to_string().starts_with("which-species:"));
        assert_eq!(r.changed_count(), 0);
        // Removing a's snow leopard would take its only individual with it.
        let error = r.apply(&mut h, Edit::RemoveSpecies { files: vec![a.clone()], species: "Snow leopard".into() }).unwrap_err();
        assert!(error.to_string().starts_with("last-individual:"));
        let error = r.apply(&mut h, Edit::RemoveIndividual { files: vec![a.clone()], individual: "SL01".into() }).unwrap_err();
        assert!(error.to_string().starts_with("last-individual:"));
        r.apply(&mut h, Edit::RemoveSpecies { files: vec![a], species: "Blue sheep".into() }).unwrap();
        assert!(r.export(&Scope::Changed).lines().skip(1).all(|row| !row.contains("Blue sheep")));
        assert!(h.edits().len() == 1);
    }

    #[test]
    fn undo_and_replay() {
        let (mut r, mut h) = load(TAGS);
        let c = file(&r, "c.jpg");
        r.apply(&mut h, Edit::Rating { files: vec![c.clone()], rating: 5 }).unwrap();
        r.apply(&mut h, Edit::AddSpecies { files: vec![c.clone()], species: "Hare".into() }).unwrap();
        assert!(r.undo(&mut h));
        assert_eq!(r.all.iter().find(|x| x.media == c).unwrap().current.species(), ["Pika spp."]);
        assert_eq!(r.changed_count(), 1);
        // Setting the rating back to what the table says leaves nothing changed.
        r.apply(&mut h, Edit::Rating { files: vec![c.clone()], rating: 3 }).unwrap();
        assert_eq!(r.changed_count(), 0);

        // A saved list of edits applies to a fresh read of the same table, and
        // edits for files no longer there are dropped.
        let saved = vec![
            Edit::Rating { files: vec![c], rating: 1 },
            Edit::Rating { files: vec!["/gone.jpg".into()], rating: 1 },
        ];
        let (mut again, mut h2) = load(TAGS);
        assert_eq!(again.replay(&saved, &mut h2), 1);
        assert_eq!(again.changed_count(), 1);
        let json = serde_json::to_string(h2.edits()).unwrap();
        assert!(json.contains("\"op\":\"rating\""), "{json}");
    }

    #[test]
    fn missing_columns_are_added_when_an_edit_needs_them() {
        let text = "path,species\n/d/a/x.jpg,Fox\n/d/a/y.jpg,Hare\n";
        let (mut r, mut h) = load(text);
        let x = file(&r, "x.jpg");
        r.apply(&mut h, Edit::Rating { files: vec![x.clone()], rating: 4 }).unwrap();
        r.apply(&mut h, Edit::AddIndividual { files: vec![x], individual: "F1".into(), species: None }).unwrap();
        let out = r.export(&Scope::All);
        assert_eq!(out, "\u{feff}path,species,individual,rating\n/d/a/x.jpg,Fox,F1,4\n/d/a/y.jpg,Hare,,\n");
    }

    #[test]
    fn some_scope_exports_chosen_files() {
        let (r, _) = load(TAGS);
        let kept = r.query(&Filters { species: vec!["Snow leopard".into()], ..Default::default() }, Order::Time);
        let out = r.export(&Scope::Some(kept));
        assert_eq!(rows(&out).len(), 3); // a's two rows and b's one
    }
}
