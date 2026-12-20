//! One record per media file, merged from the table's rows (after Waxbill's
//! `browse/records.rs`), with filters and faceted counts: each facet's values
//! are counted under every filter except its own.

use std::cell::OnceCell;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

use crate::deploy_path;
use crate::table::Table;

/// A species and an individual from one row; either may be empty.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, Default)]
pub struct Pair {
    pub species: String,
    pub individual: String,
}

pub const ATTRIBUTES: [&str; 4] = ["count", "sex", "life_stage", "behavior"];

/// Materialized only for the viewer and files with observation or label edits.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Observation {
    pub source: Option<usize>,
    pub pair: Pair,
    pub values: [String; 4],
}

/// What the panel can change on a file.
#[derive(Clone, Debug, Serialize)]
pub struct Labels {
    pub pairs: Vec<Pair>,
    /// None reads the original rows directly.
    #[serde(skip)]
    pub observations: Option<Vec<Observation>>,
    /// -1 (rejected) to 5; 0 is "no rating", None is an empty cell.
    pub rating: Option<i8>,
    pub keywords: Option<Box<str>>,
    pub description: Option<Box<str>>,
    pub description_conflict: bool,
}

impl Labels {
    pub fn species(&self) -> Vec<&str> {
        distinct(self.pairs.iter().map(|pair| pair.species.as_str()))
    }

    pub fn individuals(&self) -> Vec<&str> {
        distinct(self.pairs.iter().map(|pair| pair.individual.as_str()))
    }

    /// Same labels, whatever the order of the pairs.
    pub fn same_as(&self, other: &Labels) -> bool {
        let sorted = |labels: &Labels| {
            let mut pairs = labels.pairs.clone();
            pairs.sort();
            pairs
        };
        self.keywords == other.keywords && self.description == other.description && self.description_conflict == other.description_conflict
            && self.rating == other.rating && sorted(self) == sorted(other)
            && self.observations == other.observations
    }
}

fn distinct<'a>(values: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut out: Vec<&str> = Vec::new();
    for value in values {
        if !value.is_empty() && !out.contains(&value) {
            out.push(value);
        }
    }
    out
}

pub struct Record {
    /// The media path as the table names it, without a sidecar's `.xmp`. Rows
    /// naming the media or its sidecar are the same file, as in Serval.
    pub media: String,
    pub name: String,
    /// The folder below what every file's folder shares ("DQ01/100MEDIA").
    pub folder: String,
    pub deployment: String,
    pub datetime: String,
    pub video: bool,
    /// The table rows this file came from, in table order.
    pub rows: Vec<usize>,
    pub original: Labels,
    pub current: Labels,
    /// Whether `current` differs from `original`, kept by `set_current`
    /// because filters and counts ask it for every file.
    is_changed: bool,
    words: OnceCell<Box<[String]>>,
}

impl Record {
    pub fn changed(&self) -> bool {
        self.is_changed
    }

    pub fn set_current(&mut self, labels: Labels) {
        if self.current.description != labels.description || self.current.keywords != labels.keywords
            || self.current.description_conflict != labels.description_conflict {
            self.words.take();
        }
        self.is_changed = !labels.same_as(&self.original);
        self.current = labels;
    }
}

/// Where each file's deployment came from.
#[derive(Clone, Debug, Serialize)]
pub struct DeploymentSource {
    pub from_column: bool,
    /// The path level used (1-based), when derived from the path.
    pub level: Option<i32>,
    pub detected: Option<i32>,
    /// The directory levels of a sample path, for a chooser.
    pub levels: Vec<String>,
}

/// The columns the model reads and the export writes.
pub struct Columns {
    pub path: usize,
    pub species: Option<usize>,
    pub individual: Option<usize>,
    pub rating: Option<usize>,
    pub keywords: Option<usize>,
    pub attributes: [Option<usize>; 4],
    pub description: Option<usize>,
    pub datetime: Option<usize>,
    pub deployment: Option<usize>,
    /// Per-observation columns: they belong to one species or individual, so a
    /// regenerated row takes them from the original row with the same pair.
    pub observation: Vec<usize>,
}

impl Columns {
    fn find(table: &Table) -> Result<Columns> {
        let Some(path) = table.column("path") else {
            bail!("missing-column: the table has no 'path' column");
        };
        let species = table.column("species");
        if species.is_none() && table.column("xmp_status").is_none() {
            bail!("missing-column: the table has no 'species' column");
        };
        Ok(Columns {
            path,
            species,
            individual: table.column("individual"),
            rating: table.column("rating"),
            keywords: table.column("keywords"),
            attributes: ATTRIBUTES.map(|name| table.column(name)),
            description: table.column("description"),
            datetime: table.column("datetime").or_else(|| table.column("datetime_original")),
            deployment: table.column("deployment"),
            observation: ["count", "sex", "bodypart", "life_stage", "behavior"]
                .iter()
                .filter_map(|name| table.column(name))
                .collect(),
        })
    }
}

pub struct Records {
    pub table: Table,
    pub columns: Columns,
    pub all: Vec<Record>,
    pub(crate) by_media: HashMap<String, usize>,
    /// For each table row, its record.
    pub row_record: Vec<Option<usize>>,
    pub issues: crate::serval_time::Issues,
    pub deployment_source: DeploymentSource,
    /// Every file in each `Order`, sorted once: time, deployment and name do
    /// not change with edits, and re-sorting on every filter change is the
    /// slowest part of a query.
    orders: [OnceCell<Vec<usize>>; 3],
}

/// Serval's reading of a rating cell: a whole number from -1 to 5 ("3.0" is 3).
pub fn parse_rating(text: &str) -> Option<i8> {
    text.trim()
        .parse::<f64>()
        .ok()
        .filter(|r| r.fract() == 0.0 && (-1.0..=5.0).contains(r))
        .map(|r| r as i8)
}

/// The media a path names: the path itself, or a sidecar's path without `.xmp`.
pub fn media_of(path: &str) -> &str {
    let cut = path.len().saturating_sub(4);
    if path.len() > 4 && path.is_char_boundary(cut) && path[cut..].eq_ignore_ascii_case(".xmp") {
        &path[..cut]
    } else {
        path
    }
}

fn components(path: &str) -> Vec<&str> {
    path.split(['/', '\\']).collect()
}

impl Records {
    /// `level` forces the deployment's path level when the table has no
    /// `deployment` column; `None` detects it as the time analysis does.
    pub fn from_table(table: Table, level: Option<i32>) -> Result<Records> {
        let columns = Columns::find(&table)?;
        let mut by_media: HashMap<String, usize> = HashMap::new();
        let mut all: Vec<Record> = Vec::new();
        let mut row_record = Vec::with_capacity(table.rows.len());
        let time = crate::serval_time::TimeColumns::find(|name| {
            table.column(name).or_else(|| (name == "datetime").then_some(columns.datetime).flatten())
        });
        let mut issues = crate::serval_time::Issues::default();
        for row in 0..table.rows.len() {
            let path = table.cell(row, Some(columns.path));
            let timestamp = match time.read(|index| table.cell(row, Some(index))) {
                Ok(value) => Some(value),
                Err((kind, reason)) => {
                    if time.has_time() || kind != "missing" {
                        issues.record(row + 2, path, kind, reason);
                    }
                    if matches!(kind, "read_failed" | "init_failed") {
                        row_record.push(None);
                        continue;
                    }
                    None
                }
            };
            let media = media_of(path).to_string();
            let index = *by_media.entry(media.clone()).or_insert_with(|| {
                let parts = components(&media);
                let name = parts.last().copied().unwrap_or("").to_string();
                let extension = name.rsplit_once('.').map_or("", |(_, ext)| ext).to_ascii_lowercase();
                all.push(Record {
                    media,
                    // The same list as the web side's media.js VIDEO_RE.
                    video: matches!(extension.as_str(), "mp4" | "mov" | "avi" | "m4v" | "mkv"),
                    name,
                    folder: String::new(),
                    deployment: String::new(),
                    datetime: String::new(),
                    rows: Vec::new(),
                    original: Labels { pairs: Vec::new(), observations: None, rating: None, keywords: None, description: None, description_conflict: false },
                    current: Labels { pairs: Vec::new(), observations: None, rating: None, keywords: None, description: None, description_conflict: false },
                    is_changed: false,
                    words: OnceCell::new(),
                });
                all.len() - 1
            });
            row_record.push(Some(index));
            let record = &mut all[index];
            record.rows.push(row);
            let pair = Pair {
                species: table.cell(row, columns.species).to_string(),
                individual: table.cell(row, columns.individual).to_string(),
            };
            if !record.original.pairs.contains(&pair) {
                record.original.pairs.push(pair);
            }
            let words = table.cell(row, columns.keywords);
            if !words.is_empty() && Some(words) != record.original.keywords.as_deref() {
                let mut items: Vec<&str> = Vec::new();
                for word in record.original.keywords.as_deref().unwrap_or("").split('|').chain(words.split('|')).map(str::trim) {
                    if !word.is_empty() && !items.iter().any(|w| w.eq_ignore_ascii_case(word)) { items.push(word); }
                }
                if !items.is_empty() { record.original.keywords = Some(items.join("|").into()); }
            }
            if let Some(value) = columns.description.and_then(|c| table.rows[row].cells.get(c))
                && !value.trim().is_empty()
            {
                match record.original.description.as_deref() {
                    None => record.original.description = Some(value.as_str().into()),
                    Some(first) if first != value => record.original.description_conflict = true,
                    _ => {}
                }
            }
            if record.original.rating.is_none() {
                record.original.rating = parse_rating(table.cell(row, columns.rating));
            }
            if record.datetime.is_empty() {
                record.datetime = timestamp.map(|t| t.to_string()).unwrap_or_default();
            }
            if record.deployment.is_empty() && columns.deployment.is_some() {
                record.deployment = table.cell(row, columns.deployment).to_string();
            }
        }
        if all.iter().any(|record| record.media.is_empty()) {
            bail!("missing-path: some rows have an empty 'path'");
        }
        for record in &mut all {
            // A row with nothing in it says nothing when the file has other rows.
            if record.original.pairs.len() > 1 {
                record.original.pairs.retain(|pair| !(pair.species.is_empty() && pair.individual.is_empty()));
            }
            record.set_current(record.original.clone());
        }

        let deployment_source = if columns.deployment.is_some() {
            DeploymentSource { from_column: true, level: None, detected: None, levels: Vec::new() }
        } else {
            let paths: Vec<&str> = all.iter().map(|record| record.media.as_str()).collect();
            let levels = paths
                .first()
                .map(|path| deploy_path::get_path_levels(path.to_string()))
                .unwrap_or_default();
            let max = levels.len() as i32;
            let detected = deploy_path::detect_deployment_path_index(&paths);
            // As the time analysis does: the caller's choice, the detected level,
            // else the folder just above the file.
            let chosen = level
                .filter(|l| (1..=max).contains(l))
                .or(detected.filter(|l| (1..=max).contains(l)))
                .unwrap_or(max);
            for record in &mut all {
                // Unlike the charts, a path at another depth does not stop the
                // review: that file just has no deployment.
                record.deployment = deploy_path::deployment_from_path(&record.media, chosen).unwrap_or_default();
            }
            DeploymentSource { from_column: false, level: (max > 0).then_some(chosen), detected, levels }
        };

        // Folders below the common prefix of every file's folder.
        let parents: Vec<Vec<&str>> = all
            .iter()
            .map(|record| {
                let parts = components(&record.media);
                parts[..parts.len().saturating_sub(1)].to_vec()
            })
            .collect();
        let shared = parents.iter().skip(1).fold(parents.first().map_or(0, Vec::len), |shared, parent| {
            shared.min(parent.len()).min(
                parents[0].iter().zip(parent).take_while(|(a, b)| a == b).count(),
            )
        });
        let folders: Vec<String> = parents
            .iter()
            .map(|parent| {
                let below = parent[shared.min(parent.len())..].join("/");
                if below.is_empty() { parent.last().copied().unwrap_or("").to_string() } else { below }
            })
            .collect();
        for (record, folder) in all.iter_mut().zip(folders) {
            record.folder = folder;
        }

        Ok(Records { table, columns, all, by_media, row_record, issues, deployment_source, orders: Default::default() })
    }

    pub fn original_observations(&self, record: &Record) -> Vec<Observation> {
        let columns = self.columns.attributes;
        record.rows.iter().filter_map(|&row| {
            let species = self.table.cell(row, self.columns.species);
            let individual = self.table.cell(row, self.columns.individual);
            let pair = record.original.pairs.iter().find(|p| p.species == species && p.individual == individual)?;
            Some(Observation {
                source: Some(row),
                pair: pair.clone(),
                values: columns.map(|col| col.and_then(|c| self.table.rows[row].cells.get(c)).cloned().unwrap_or_default()),
            })
        }).collect()
    }

    pub fn changed_count(&self) -> usize {
        self.all.iter().filter(|record| record.changed()).count()
    }

    /// Values seen in a field, most used first, for suggestions.
    pub fn values(&self, individuals: bool) -> Vec<(String, usize)> {
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for record in &self.all {
            let values = if individuals { record.current.individuals() } else { record.current.species() };
            for value in values {
                *counts.entry(value).or_default() += 1;
            }
        }
        let mut out: Vec<(String, usize)> = counts.into_iter().map(|(v, n)| (v.to_string(), n)).collect();
        out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        out
    }

    /// The records the filters keep, in `order`.
    pub fn query(&self, filters: &Filters, order: Order) -> Vec<usize> {
        let query = Query::new(filters);
        self.sorted(order).iter().copied().filter(|&i| query.keeps(self, &self.all[i])).collect()
    }

    fn sorted(&self, order: Order) -> &[usize] {
        self.orders[order as usize].get_or_init(|| {
            let mut all: Vec<usize> = (0..self.all.len()).collect();
            let by_time = |a: &Record, b: &Record| a.datetime.cmp(&b.datetime).then_with(|| a.media.cmp(&b.media));
            let records = &self.all;
            match order {
                Order::Time => all.sort_by(|&a, &b| by_time(&records[a], &records[b])),
                Order::Deployment => all.sort_by(|&a, &b| {
                    natural(&records[a].deployment, &records[b].deployment)
                        .then_with(|| by_time(&records[a], &records[b]))
                }),
                Order::Name => all.sort_by(|&a, &b| {
                    natural(&records[a].name, &records[b].name).then_with(|| records[a].media.cmp(&records[b].media))
                }),
            }
            all
        })
    }

    pub fn keeps(&self, index: usize, filters: &Filters) -> bool {
        Query::new(filters).keeps(self, &self.all[index])
    }

    // Borrow CSV cells until the first observation edit. Counts and the query
    // visit exactly the same rows, including repeated species/individual pairs.
    fn visit_rows<'a>(&'a self, record: &'a Record, mut visit: impl FnMut([&'a str; 6])) {
        if let Some(rows) = &record.current.observations {
            for o in rows {
                visit([&o.pair.species, &o.pair.individual, &o.values[0], &o.values[1], &o.values[2], &o.values[3]]);
            }
        } else {
            for &i in &record.rows {
                let species = self.table.cell(i, self.columns.species);
                let id = self.table.cell(i, self.columns.individual);
                if species.is_empty() && id.is_empty() && !record.original.pairs.iter().any(|p| p.species.is_empty() && p.individual.is_empty()) {
                    continue;
                }
                let [count, sex, stage, behavior] = self.columns.attributes.map(|col| self.table.cell(i, col));
                visit([species, id, count, sex, stage, behavior]);
            }
        }
    }

    fn notes<'a>(&'a self, record: &'a Record) -> impl Iterator<Item = &'a str> {
        record.current.description.as_deref().into_iter().chain(
            record.rows.iter().filter(|_| record.current.description_conflict)
                .map(|&i| self.table.cell(i, self.columns.description)))
    }

    fn keywords<'a>(&self, record: &'a Record) -> &'a [String] {
        record.words.get_or_init(|| self.parse_words(record).into_boxed_slice())
    }

    fn parse_words(&self, record: &Record) -> Vec<String> {
        let mut values = Vec::new();
        let mut add = |s: &str| {
            let word = s.trim().to_lowercase();
            if !word.is_empty() && !values.contains(&word) {
                values.push(word);
            }
        };
        if let Some(words) = &record.current.keywords {
            words.split('|').for_each(&mut add);
        }
        for note in self.notes(record) {
            for part in note.split_whitespace().filter_map(|part| part.strip_prefix('#')) {
                add(part.split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-').next().unwrap_or(""));
            }
        }
        values
    }

    pub fn counts(&self, filters: &Filters) -> Counts {
        let query = Query::new(filters);
        let mut rows: [HashMap<&str, usize>; 6] = Default::default();
        let mut deployments = HashMap::new();
        let mut folders = HashMap::new();
        let mut words = HashMap::new();
        let mut counts = Counts::default();
        let mut unique: [Vec<&str>; 6] = Default::default();
        for record in &self.all {
            counts.has_notes |= record.current.description.is_some();
            let passes = query.file_passes(self, record);
            let keywords = self.keywords(record);
            let keyword_match = query.words_match(keywords);
            let file_match = passes.iter().all(|&ok| ok);
            let mut matched = false;
            for values in &mut unique { values.clear(); }
            self.visit_rows(record, |row| {
                counts.has_counts |= !row[2].trim().is_empty();
                let ok = query.row_passes(row);
                matched |= ok.iter().all(|&b| b);
                if file_match && keyword_match {
                    for i in [0, 1, 3, 4, 5] {
                        if !ok.iter().enumerate().all(|(j, &b)| b || j == i) { continue; }
                        let mut collect = |v| {
                            let seen = if i < 2 { unique[i].contains(&v) }
                                else { unique[i].iter().any(|old| old.eq_ignore_ascii_case(v)) };
                            if !seen { unique[i].push(v); }
                        };
                        if i < 2 { collect(row[i]); }
                        else { row[i].split('|').map(str::trim).filter(|v| !v.is_empty()).for_each(collect); }
                    }
                }
            });
            for i in [0, 1, 3, 4, 5] {
                for &v in &unique[i] { *rows[i].entry(v).or_default() += 1; }
            }
            if !matched { continue; }
            if file_match && keyword_match {
                counts.total += 1;
                counts.changed += record.changed() as usize;
                // Keyword choices narrow the current set, so these are co-occurrences.
                for word in keywords { *words.entry(word.as_str()).or_insert(0) += 1; }
            }
            if !keyword_match { continue; }
            let counted = |facet| passes.iter().enumerate().all(|(i, &ok)| ok || i == facet);
            if counted(0) { counts.ratings[(rating_bucket(record.current.rating) + 1) as usize] += 1; }
            if counted(1) { *deployments.entry(record.deployment.as_str()).or_insert(0) += 1; }
            if counted(2) { *folders.entry(record.folder.as_str()).or_insert(0) += 1; }
            if counted(3) { counts.media_types[record.video as usize] += 1; }
        }
        let [species, individuals, _, sex, stage, behavior] = rows;
        let sorted = |map: HashMap<&str, usize>, alphabetic: bool| {
            let mut out: Vec<_> = map.into_iter().map(|(v, n)| (v.to_string(), n)).collect();
            if alphabetic { out.sort_by(|a, b| natural(&a.0, &b.0)); }
            else { by_frequency(&mut out); }
            out
        };
        counts.species = sorted(species, false);
        counts.individuals = sorted(individuals, false);
        counts.deployments = sorted(deployments, true);
        counts.folders = sorted(folders, true);
        counts.keywords = sorted(words, false);
        let normalized = |map: HashMap<&str, usize>| {
            let mut merged = HashMap::new();
            for (label, count) in map {
                *merged.entry(label.to_ascii_lowercase()).or_insert(0) += count;
            }
            let mut values = merged.into_iter().collect::<Vec<_>>();
            by_frequency(&mut values);
            values
        };
        counts.sex = normalized(sex);
        counts.life_stage = normalized(stage);
        counts.behavior = normalized(behavior);
        counts
    }
}

/// The rating a filter sees: an empty cell counts as no rating.
pub fn rating_bucket(rating: Option<i8>) -> i8 {
    rating.unwrap_or(0)
}

/// What the filters keep; an empty list keeps everything. `""` in species or
/// individuals selects files with none.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Filters {
    pub text: String,
    pub has_note: Option<bool>,
    pub keywords: Vec<String>,
    pub sex: Vec<String>,
    pub life_stage: Vec<String>,
    pub behavior: Vec<String>,
    pub min_count: Option<u32>,
    pub max_count: Option<u32>,
    pub species: Vec<String>,
    pub individuals: Vec<String>,
    pub ratings: Vec<i8>,
    pub video: Option<bool>,
    pub deployments: Vec<String>,
    pub folders: Vec<String>,
    /// Inclusive dates, `yyyy-mm-dd`; empty is open.
    pub from: String,
    pub to: String,
    /// Inclusive times of day, `hh:mm`; empty is open. A range whose start is
    /// after its end runs over midnight (20:00 to 05:00).
    pub time_from: String,
    pub time_to: String,
    /// Only files the user has changed.
    pub changed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Order {
    Time,
    Deployment,
    Name,
}

fn by_frequency(values: &mut [(String, usize)]) {
    values.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
}

struct Query<'a> {
    filters: &'a Filters,
    text: String,
    species: HashSet<&'a str>,
    individuals: HashSet<&'a str>,
    deployments: HashSet<&'a str>,
    folders: HashSet<&'a str>,
}

impl<'a> Query<'a> {
    fn new(filters: &'a Filters) -> Self {
        let set = |values: &'a [String]| values.iter().map(String::as_str).collect();
        Self {
            filters,
            text: filters.text.trim().to_lowercase(),
            species: set(&filters.species),
            individuals: set(&filters.individuals),
            deployments: set(&filters.deployments),
            folders: set(&filters.folders),
        }
    }

    fn words_match(&self, words: &[String]) -> bool {
        self.filters.keywords.iter().all(|v| words.contains(v))
    }

    fn keeps(&self, records: &Records, record: &Record) -> bool {
        if !self.file_passes(records, record).iter().all(|&ok| ok) { return false; }
        if !self.filters.keywords.is_empty() && !self.words_match(records.keywords(record)) { return false; }
        let mut matches = false;
        records.visit_rows(record, |row| matches |= self.row_passes(row).iter().all(|&ok| ok));
        matches
    }

    fn row_passes(&self, [species, id, count, sex, stage, behavior]: [&str; 6]) -> [bool; 6] {
        let f = self.filters;
        let any = |wanted: &[String], value: &str| wanted.is_empty() ||
            value.split('|').any(|v| wanted.iter().any(|w| v.trim().eq_ignore_ascii_case(w)));
        [
            self.species.is_empty() || self.species.contains(species),
            self.individuals.is_empty() || self.individuals.contains(id),
            (f.min_count.is_none() && f.max_count.is_none()) || count.trim().parse::<u32>()
                .is_ok_and(|n| f.min_count.is_none_or(|min| n >= min) && f.max_count.is_none_or(|max| n <= max)),
            any(&f.sex, sex), any(&f.life_stage, stage), any(&f.behavior, behavior),
        ]
    }

    fn file_passes(&self, records: &Records, record: &Record) -> [bool; 9] {
        let f = self.filters;
        [
            f.ratings.is_empty() || f.ratings.contains(&rating_bucket(record.current.rating)),
            self.deployments.is_empty() || self.deployments.contains(record.deployment.as_str()),
            self.folders.is_empty() || self.folders.contains(record.folder.as_str()),
            f.video.is_none_or(|video| video == record.video),
            in_range(&record.datetime, &f.from, &f.to),
            in_hours(&record.datetime, &f.time_from, &f.time_to),
            !f.changed || record.changed(),
            f.has_note.is_none_or(|present| present == record.current.description.is_some()),
            self.text.is_empty() || records.notes(record).any(|note| note.to_lowercase().contains(&self.text)),
        ]
    }
}
/// `yyyy-mm-dd` from a datetime written with `-`, `/` or `:` between the date
/// parts; None when it is not one.
pub fn date_of(datetime: &str) -> Option<String> {
    let date: String = datetime.trim().chars().take(10).collect();
    let bytes = date.as_bytes();
    let shaped = bytes.len() == 10
        && [0, 1, 2, 3, 5, 6, 8, 9].iter().all(|&i| bytes[i].is_ascii_digit())
        && [4, 7].iter().all(|&i| matches!(bytes[i], b'-' | b'/' | b':'));
    shaped.then(|| date.replace(['/', ':'], "-"))
}

fn in_range(datetime: &str, from: &str, to: &str) -> bool {
    if from.is_empty() && to.is_empty() {
        return true;
    }
    // A file without a readable date is outside every date range.
    date_of(datetime).is_some_and(|date| (from.is_empty() || date.as_str() >= from) && (to.is_empty() || date.as_str() <= to))
}

/// Minutes after midnight from the time in a datetime ("… 9:38", "…T21:05:13")
/// or from an `hh:mm` filter bound; None when there is none.
pub fn minute_of_day(text: &str) -> Option<u32> {
    let text = text.trim();
    let time = match text.find([' ', 'T']) {
        Some(at) => text[at + 1..].trim_start(),
        None if text.len() <= 5 => text,
        None => return None,
    };
    let (hours, rest) = time.split_once(':')?;
    let minutes = rest.get(..2)?;
    let (hours, minutes): (u32, u32) = (hours.parse().ok()?, minutes.parse().ok()?);
    (hours < 24 && minutes < 60).then_some(hours * 60 + minutes)
}

fn in_hours(datetime: &str, from: &str, to: &str) -> bool {
    if from.is_empty() && to.is_empty() {
        return true;
    }
    let Some(minute) = minute_of_day(datetime) else {
        // A file without a readable time is outside every time range.
        return false;
    };
    let from = minute_of_day(from).unwrap_or(0);
    let to = minute_of_day(to).unwrap_or(24 * 60 - 1);
    if from <= to {
        (from..=to).contains(&minute)
    } else {
        minute >= from || minute <= to
    }
}

/// Text order with digit runs compared as numbers: DQ2 before DQ10.
fn natural(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (a.peek().copied(), b.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let take = |chars: &mut std::iter::Peekable<std::str::Chars>| {
                    let mut run = String::new();
                    while let Some(c) = chars.peek().copied().filter(char::is_ascii_digit) {
                        run.push(c);
                        chars.next();
                    }
                    run
                };
                let (x, y) = (take(&mut a), take(&mut b));
                let (xt, yt) = (x.trim_start_matches('0'), y.trim_start_matches('0'));
                let order = xt.len().cmp(&yt.len()).then_with(|| xt.cmp(yt)).then_with(|| x.len().cmp(&y.len()));
                if order != Ordering::Equal {
                    return order;
                }
            }
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
                a.next();
                b.next();
            }
        }
    }
}

/// Counts per value of each facet under the other facets' filters, plus how
/// many files every filter keeps and how many of those are changed.
#[derive(Default, Serialize)]
pub struct Counts {
    pub has_notes: bool,
    pub has_counts: bool,
    pub keywords: Vec<(String, usize)>,
    pub sex: Vec<(String, usize)>,
    pub life_stage: Vec<(String, usize)>,
    pub behavior: Vec<(String, usize)>,
    pub total: usize,
    pub changed: usize,
    pub species: Vec<(String, usize)>,
    pub individuals: Vec<(String, usize)>,
    /// Ratings -1 (rejected) to 5, with 0 counting empty cells too.
    pub ratings: [usize; 7],
    /// Photo and video counts under all other filters.
    pub media_types: [usize; 2],
    pub deployments: Vec<(String, usize)>,
    pub folders: Vec<(String, usize)>,
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn records(text: &str) -> Records {
        Records::from_table(Table::parse(text.as_bytes()).unwrap(), None).unwrap()
    }

    fn find<'a>(records: &'a Records, name: &str) -> &'a Record {
        records.all.iter().find(|r| r.name == name).unwrap()
    }

    #[test]
    fn media_type_combines_with_other_facets() {
        let r = records("path,species,rating,datetime\n/a.jpg,Fox,3,2024-01-01 01:00:00\n/b.MOV.xmp,Fox,3,2024-01-01 02:00:00\n/c.mp4,Hare,5,2024-01-01 03:00:00\n");
        let filters: Filters = serde_json::from_str(r#"{"video":true,"species":["Fox"],"ratings":[3],"time_to":"02:30"}"#).unwrap();
        assert_eq!(r.query(&filters, Order::Name), [1]);
        assert_eq!(r.counts(&filters).total, 1);
        assert_eq!(r.counts(&filters).media_types, [1, 1]);
    }

    /// Waxbill's `rows_merge_per_file_and_counts_are_faceted`, unchanged in substance.
    #[test]
    fn rows_merge_per_file_and_counts_are_faceted() {
        let r = records(
            "path,species,individual,rating\n\
             /d/DQ01/a.jpg,Snow leopard,SL01,5\n\
             /d/DQ01/a.jpg,Blue sheep,,5\n\
             /d/DQ02/b.jpg,Snow leopard,,\n\
             /d/DQ02/c.jpg.xmp,,,3\n",
        );
        assert_eq!(r.all.len(), 3);
        let a = find(&r, "a.jpg");
        assert_eq!(
            (a.current.species().len(), a.current.rating, a.deployment.as_str(), a.folder.as_str()),
            (2, Some(5), "DQ01", "DQ01")
        );
        assert!(r.all.iter().any(|x| x.media == "/d/DQ02/c.jpg" && x.rows == [3]));

        let filters = Filters { species: vec!["Snow leopard".into()], ..Default::default() };
        assert_eq!(r.query(&filters, Order::Time).len(), 2);
        let counts = r.counts(&filters);
        // The species list still counts every species (its own filter is not applied) …
        assert!(counts.species.contains(&("Blue sheep".to_string(), 1)));
        // … while the rating list counts only snow leopards: b unrated, a rated 5.
        assert_eq!(counts.ratings, [0, 1, 0, 0, 0, 0, 1]);
        assert_eq!(counts.total, 2);
    }

    #[test]
    fn windows_paths_split_on_backslashes() {
        // std::path on wasm32 is Unix: a Windows path would be one component.
        let r = records(
            "path,species\n\
             D:\\survey\\col\\DQ01\\100MEDIA\\IMG_0001.JPG,Snow leopard\n\
             D:\\survey\\col\\DQ02\\100MEDIA\\IMG_0001.JPG.XMP,Pika spp.\n",
        );
        assert_eq!(r.all.len(), 2);
        let second = &r.all[1];
        assert_eq!(second.media, "D:\\survey\\col\\DQ02\\100MEDIA\\IMG_0001.JPG");
        assert_eq!((second.name.as_str(), second.folder.as_str()), ("IMG_0001.JPG", "DQ02/100MEDIA"));
        assert_eq!(r.deployment_source.detected, Some(3));
        assert_eq!(second.deployment, "DQ02");
    }

    #[test]
    fn media_and_sidecar_rows_are_one_file() {
        let r = records("path,species\n/d/a/x.JPG,Fox\n/d/a/x.JPG.xmp,Hare\n/d/a/y.mov,Fox\n");
        assert_eq!(r.all.len(), 2);
        assert_eq!(r.all[0].current.species(), ["Fox", "Hare"]);
        assert!(r.all[1].video);
    }

    #[test]
    fn every_video_extension_the_viewer_knows_is_a_video() {
        let r = records("path,species\n/d/a.mp4,Fox\n/d/b.MOV,Fox\n/d/c.avi,Fox\n/d/d.m4v,Fox\n/d/e.mkv,Fox\n/d/f.jpg,Fox\n");
        assert_eq!(r.all.iter().map(|x| x.video).collect::<Vec<_>>(), [true, true, true, true, true, false]);
    }

    #[test]
    fn empty_rating_is_not_zero_but_filters_as_unrated() {
        let r = records("path,species,rating\n/d/a/x.jpg,Fox,\n/d/a/y.jpg,Fox,0\n/d/a/z.jpg,Fox,3.0\n");
        let ratings: Vec<Option<i8>> = r.all.iter().map(|x| x.original.rating).collect();
        assert_eq!(ratings, [None, Some(0), Some(3)]);
        let unrated = Filters { ratings: vec![0], ..Default::default() };
        assert_eq!(r.query(&unrated, Order::Time).len(), 2);
    }

    #[test]
    fn deployment_column_wins_and_dates_filter() {
        let r = records(
            "path,species,deployment,datetime\n\
             /x/a/1.jpg,Fox,007,2024/05/14 23:00:00\n\
             /x/b/2.jpg,Fox,008,2024-05-15 10:46:46\n\
             /x/b/3.jpg,Fox,008,\n",
        );
        assert!(r.deployment_source.from_column);
        assert_eq!(r.all[0].deployment, "007");
        let may15 = Filters { from: "2024-05-15".into(), to: "2024-05-15".into(), ..Default::default() };
        assert_eq!(r.query(&may15, Order::Time), [1]);
    }

    #[test]
    fn times_of_day_filter_and_run_over_midnight() {
        let r = records(
            "path,species,datetime\n\
             /x/a/1.jpg,Fox,2024/05/14 23:00:00\n\
             /x/a/2.jpg,Fox,2026/1/14 9:38\n\
             /x/a/3.jpg,Fox,2024-05-15T04:59:59+08:00\n\
             /x/a/4.jpg,Fox,2024-05-15 18:00:00\n\
             /x/a/5.jpg,Fox,\n",
        );
        let kept = |from: &str, to: &str| {
            let filters = Filters { time_from: from.into(), time_to: to.into(), ..Default::default() };
            let mut kept = r.query(&filters, Order::Name);
            kept.sort();
            kept
        };
        assert_eq!(kept("06:00", "18:00"), [1, 3]);
        assert_eq!(kept("20:00", "05:00"), [0, 2]);
        assert_eq!(kept("", "05:00"), [2]);
        assert_eq!(kept("18:00", ""), [0, 3]);
        assert_eq!(kept("", ""), [0, 1, 2, 3, 4]);
    }

    #[test]
    fn orders() {
        let r = records(
            "path,species,datetime\n\
             /x/DQ10/b.jpg,Fox,2024-01-01 00:00:00\n\
             /x/DQ2/a.jpg,Fox,2024-01-02 00:00:00\n\
             /x/DQ2/c.jpg,Fox,2023-12-31 00:00:00\n",
        );
        let all = Filters::default();
        assert_eq!(r.query(&all, Order::Time), [2, 0, 1]);
        assert_eq!(r.query(&all, Order::Deployment), [2, 1, 0]);
        assert_eq!(r.query(&all, Order::Name), [1, 0, 2]);
    }

    #[test]
    fn missing_species_column_is_refused() {
        let error = Records::from_table(Table::parse(b"path,rating\na.jpg,5\n").unwrap(), None).err().unwrap();
        assert!(error.to_string().starts_with("missing-column:"));
    }
}
