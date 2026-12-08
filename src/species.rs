//! Species analysis (maze-stats): aggregate a `tags.csv` that carries the extended
//! optional columns — `project`, `collection`, `deployment`, `species`, `event_id`
//! — into per-species counts, filtered by project / collection / deployment.
//!
//! Self-contained (holds its own polars `DataFrame`) so it doesn't disturb the
//! time-analysis pipeline in `data.rs`. Two metrics, straight from `tags.csv`:
//!   - detections = row count per species ("有效探测次数")
//!   - captures   = distinct `event_id` per species ("独立捕获次数")
//! Columns are matched case-insensitively and are all optional; a plain
//! time-analysis `tags.csv` (no `species`) simply reports `has_species() == false`.

use anyhow::{Context, Result, anyhow, bail};
use polars::prelude::*;
use polars_io::prelude::{CsvReadOptions, CsvWriter, SerReader, SerWriter};
use chrono::{NaiveDateTime, Timelike};
use std::collections::{HashMap, HashSet};
use std::io::Cursor;

/// Sent by the UI when there is no `project` column (or "all projects").
pub const PROJECT_ALL: &str = "__all__";

/// What is known about one deployment from outside the table: a trap_info or
/// Camtrap DP deployments table, or typed in. A value here replaces the
/// table's own; `None` leaves the table's value.
#[derive(Clone, Debug, Default)]
pub struct DeploymentInfo {
    pub deployment: String,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub camera_days: Option<f64>,
}

/// The taxonomy of one `species` value, from a taglist. As with
/// `DeploymentInfo`, `None` leaves the table's value. `rank` "null" marks a
/// tag that is not an animal, as in the taglist.
#[derive(Clone, Debug, Default)]
pub struct TaxonInfo {
    pub species: String,
    pub scientific_name: Option<String>,
    pub class: Option<String>,
    pub order: Option<String>,
    pub family: Option<String>,
    pub genus: Option<String>,
    pub rank: Option<String>,
    /// Protection levels, as a maze taglist writes them: the IUCN Red List
    /// and China's Red List (`LC` … `CR`), and China's list of key protected
    /// wildlife (`I`, `II`, or `三有`).
    pub iucn: Option<String>,
    pub red_list_china: Option<String>,
    pub national_key: Option<String>,
}

/// Columns filled from `DeploymentInfo`: (lowercased key, name when added).
const DEPLOYMENT_FIELDS: [(&str, &str); 3] =
    [("latitude", "latitude"), ("longitude", "longitude"), ("camera_days", "camera_days")];

/// Columns filled from `TaxonInfo`, in its field order.
const TAXON_FIELDS: [(&str, &str); 9] = [
    ("mazescientificname", "mazeScientificName"),
    ("classcn", "classCN"),
    ("ordercn", "orderCN"),
    ("familycn", "familyCN"),
    ("genuscn", "genusCN"),
    ("rank", "rank"),
    ("protectleveliucn", "protectLevelIUCN"),
    ("protectlevelrcb", "protectLevelRCB"),
    ("protectlevelnationalkey", "protectLevelNationalKey"),
];

use crate::data::{frame_times, serval_time::{Issues, TimeColumns}};

pub struct SpeciesData {
    pub issues: Issues,
    pub has_time_columns: bool,
    range: (String, String),
    /// The table as read, plus a `deployment` derived from `path` when it has none.
    base: DataFrame,
    /// The columns of the file itself, in order: what a subset is written with.
    original: Vec<String>,
    /// `base` with the added deployment and taxonomy info filled in.
    frame: DataFrame,
    cols: HashMap<String, String>, // lowercased name -> actual column name
    deployment_info: HashMap<String, DeploymentInfo>,
    taxa: HashMap<String, TaxonInfo>,
    /// `species` values left out of the counts, the chart and the taxon
    /// choices. Their rows still are a deployment's: camera days, the map.
    excluded: HashSet<String>,
}

/// Lowercased column name -> actual name. A UTF-8 BOM (Excel writes one in
/// front of the first header) and surrounding spaces don't count.
fn column_keys(frame: &DataFrame) -> HashMap<String, String> {
    frame
        .get_column_names()
        .into_iter()
        .map(|name| (name.trim_start_matches('\u{feff}').trim().to_lowercase(), name.to_string()))
        .collect()
}

impl SpeciesData {
    pub fn from_csv_text(csv: &str) -> Result<Self> {
        // Every column is read as text, as Serval reads `tags.csv`: inference
        // turns a deployment or individual `001` into 1, and fails the read on
        // a column that is numeric only in its first rows. Numeric columns
        // (coordinates, camera_days) are cast where they are used.
        let frame = CsvReadOptions::default()
            .with_has_header(true)
            .with_infer_schema_length(Some(0))
            .into_reader_with_file_handle(Cursor::new(csv.as_bytes()))
            .finish()
            .context("failed to read CSV for species analysis")?;
        let cols = column_keys(&frame);
        let time = TimeColumns::find(|name| cols.get(name).and_then(|actual| frame.get_column_index(actual)));
        let times = frame_times(&frame, &time)?;
        let paths = cols.get("path").and_then(|name| frame.column(name).ok()).and_then(|c| c.str().ok());
        let mut issues = Issues::default();
        let mut keep = Vec::with_capacity(times.len());
        let (mut min, mut max): (Option<NaiveDateTime>, Option<NaiveDateTime>) = (None, None);
        for (row, result) in times.into_iter().enumerate() {
            keep.push(!matches!(result, Err(("read_failed" | "init_failed", _))));
            match result {
                Ok(time) => {
                    min = Some(min.map_or(time, |lo| lo.min(time)));
                    max = Some(max.map_or(time, |hi| hi.max(time)));
                }
                Err(("missing", _)) if !time.has_time() => (),
                Err((kind, reason)) => issues.record(row + 2, paths.and_then(|p| p.get(row)).unwrap_or(""), kind, reason),
            }
        }
        let date = |at: Option<NaiveDateTime>| at.map(|t| t.date().to_string()).unwrap_or_default();
        let frame = if keep.contains(&false) { frame.filter(&keep.into_iter().collect())? } else { frame };
        let original = frame.get_column_names().into_iter().map(|name| name.to_string()).collect();
        Ok(Self {
            issues, has_time_columns: time.has_time(), range: (date(min), date(max)),
            base: frame.clone(),
            original,
            frame,
            cols,
            deployment_info: HashMap::new(),
            taxa: HashMap::new(),
            excluded: HashSet::new(),
        })
    }

    /// A frame in the same view, for the helpers that read one column of it.
    fn view(frame: DataFrame, cols: HashMap<String, String>) -> Self {
        Self {
            issues: Issues::default(), has_time_columns: false, range: Default::default(),
            base: DataFrame::empty(),
            original: Vec::new(),
            frame,
            cols,
            deployment_info: HashMap::new(),
            taxa: HashMap::new(),
            excluded: HashSet::new(),
        }
    }

    /// Give a table without a `deployment` column one, from a directory level
    /// of `path`, by the rule the time analysis uses: `path_index` when it is
    /// 1 or more, else the detected level, else the deepest directory. Rows
    /// whose path has no such level get none. Without a usable `path` the
    /// table stays as it is.
    pub fn derive_deployment(&mut self, path_index: i32) -> Result<()> {
        if self.actual("deployment").is_some() {
            return Ok(());
        }
        let Some(path) = self.actual("path").map(str::to_string) else {
            return Ok(());
        };
        let series = self.base.column(&path)?.as_materialized_series().cast(&DataType::String)?;
        let paths: Vec<Option<&str>> =
            series.str()?.into_iter().map(|p| p.map(str::trim).filter(|p| !p.is_empty())).collect();
        let index = if path_index >= 1 {
            path_index
        } else {
            let Some(sample) = paths.iter().flatten().next() else {
                return Ok(());
            };
            let deepest = crate::deploy_path::get_path_levels(sample.to_string()).len() as i32;
            crate::deploy_path::detect_deployment_path_index(paths.iter().flatten()).unwrap_or(deepest)
        };
        if index < 1 {
            return Ok(());
        }
        let deployments: Vec<Option<String>> = paths
            .iter()
            .map(|p| p.and_then(|p| crate::deploy_path::deployment_from_path(p, index).ok()))
            .collect();
        if deployments.iter().all(Option::is_none) {
            return Ok(());
        }
        self.base.with_column(Series::new("deployment".into(), deployments))?;
        self.rebuild()
    }

    /// Replace the added deployment info (one entry per deployment; a later
    /// entry for the same deployment wins).
    pub fn set_deployment_info(&mut self, rows: Vec<DeploymentInfo>) -> Result<()> {
        self.deployment_info = rows.into_iter().map(|row| (row.deployment.clone(), row)).collect();
        self.rebuild()
    }

    /// Replace the added taxonomy (one entry per `species` value).
    pub fn set_taxonomy(&mut self, rows: Vec<TaxonInfo>) -> Result<()> {
        self.taxa = rows.into_iter().map(|row| (row.species.clone(), row)).collect();
        self.rebuild()
    }

    /// Replace the species left out of the counts.
    pub fn set_excluded(&mut self, species: Vec<String>) {
        self.excluded = species.into_iter().collect();
    }

    /// Drop the rows of the species left out of the counts.
    fn apply_excluded(&self, lf: LazyFrame) -> LazyFrame {
        let names: Vec<String> = self.excluded.iter().cloned().collect();
        match self.actual("species").and_then(|species| any_of(species, &names)) {
            Some(left_out) => lf.filter(left_out.fill_null(lit(false)).not()),
            None => lf,
        }
    }

    /// `frame` = `base` with the added info written over the table's own
    /// values, matched by deployment and by species. A column the table lacks
    /// is added when the added info has a value for it.
    fn rebuild(&mut self) -> Result<()> {
        let mut frame = self.base.clone();
        let mut cols = column_keys(&frame);
        if let Some(key) = cols.get("deployment").cloned() {
            let info = &self.deployment_info;
            let number = |n: Option<f64>| n.map(|n| n.to_string());
            for (field, (canonical, added_name)) in DEPLOYMENT_FIELDS.iter().enumerate() {
                let pick = |row: &DeploymentInfo| {
                    number([row.latitude, row.longitude, row.camera_days][field])
                };
                fill_column(&mut frame, &mut cols, &key, canonical, added_name, |k| info.get(k).and_then(pick))?;
            }
        }
        if let Some(key) = cols.get("species").cloned() {
            let taxa = &self.taxa;
            for (field, (canonical, added_name)) in TAXON_FIELDS.iter().enumerate() {
                let pick = |row: &TaxonInfo| {
                    [
                        &row.scientific_name,
                        &row.class,
                        &row.order,
                        &row.family,
                        &row.genus,
                        &row.rank,
                        &row.iucn,
                        &row.red_list_china,
                        &row.national_key,
                    ][field]
                        .clone()
                };
                fill_column(&mut frame, &mut cols, &key, canonical, added_name, |k| taxa.get(k).and_then(pick))?;
            }
        }
        self.frame = frame;
        self.cols = cols;
        Ok(())
    }

    /// The table's own values per deployment, before anything is added:
    /// `deployment`, `latitude` and `longitude` (the mean over its rows, so
    /// per-file GPS gives a position), `camera_days` (the largest), `rows`.
    pub fn deployment_overview(&self) -> Result<DataFrame> {
        let base = Self::view(self.base.clone(), column_keys(&self.base));
        let dep = base.actual("deployment").ok_or_else(|| anyhow!("no 'deployment' column"))?.to_string();
        let camera_days = base.actual("camera_days")
            .map(|name| col(name).cast(DataType::Float64).max())
            .unwrap_or_else(|| lit(NULL).cast(DataType::Float64));
        let (latitude, longitude) = base.mean_coordinates();
        base.frame
            .clone()
            .lazy()
            .filter(col(&dep).is_not_null())
            .group_by([col(&dep).cast(DataType::String).alias("deployment")])
            .agg([
                latitude.alias("latitude"),
                longitude.alias("longitude"),
                camera_days.alias("camera_days"),
                len().alias("rows"),
            ])
            .sort(["deployment"], SortMultipleOptions::default())
            .collect()
            .context("failed to summarize deployments")
    }

    /// The table's own taxonomy per species, before anything is added:
    /// `species`, `rows`, and each of `mazeScientificName`, `classCN`,
    /// `orderCN`, `familyCN`, `genusCN`, `rank` (its first non-empty value;
    /// null when the table lacks the column). Most rows first.
    pub fn species_overview(&self) -> Result<DataFrame> {
        let base = Self::view(self.base.clone(), column_keys(&self.base));
        let species = base.actual("species").ok_or_else(|| anyhow!("this CSV has no 'species' column"))?.to_string();
        let sc = || col(&species).cast(DataType::String);
        let mut aggs = vec![len().alias("rows")];
        for (canonical, name) in TAXON_FIELDS {
            aggs.push(match base.actual(canonical) {
                Some(actual) => {
                    let value = col(actual).cast(DataType::String);
                    value.clone().filter(value.neq(lit(""))).first().alias(name)
                }
                None => lit(NULL).cast(DataType::String).alias(name),
            });
        }
        base.frame
            .clone()
            .lazy()
            .filter(sc().is_not_null().and(sc().neq(lit(""))))
            .group_by([sc().alias("species")])
            .agg(aggs)
            .sort_by_exprs(
                [col("rows"), col("species")],
                SortMultipleOptions::default().with_order_descending_multi([true, false]),
            )
            .collect()
            .context("failed to summarize species")
    }

    /// Actual column name for a canonical key, if present (case-insensitive).
    fn actual(&self, canonical: &str) -> Option<&str> {
        self.cols.get(canonical).map(String::as_str)
    }

    pub fn has_path(&self) -> bool { self.actual("path").is_some() }

    pub fn has_species(&self) -> bool { self.actual("species").is_some() }
    pub fn has_event_id(&self) -> bool { self.actual("event_id").is_some() }
    pub fn has_collection(&self) -> bool { self.actual("collection").is_some() }

    // --- cheap accessors for "light" metadata (no PreparedData build) ---

    pub fn row_count(&self) -> usize { self.frame.height() }

    /// Distinct `deployment` values (0 when the column is absent — such CSVs
    /// derive deployments from `path` and go through the eager path anyway).
    pub fn deployment_count(&self) -> usize {
        self.actual("deployment")
            .and_then(|name| self.frame.column(name).ok())
            .and_then(|c| c.as_materialized_series().n_unique().ok())
            .unwrap_or(0)
    }

    /// (min, max) date (`YYYY-MM-DD`) of the `datetime` column, read the way
    /// the time analysis reads it. Text order would not do: "2026/9/1" sorts
    /// after "2026/10/1". Values it cannot read are skipped.
    pub fn datetime_range(&self) -> (String, String) {
        self.range.clone()
    }

    /// Distinct, non-empty, sorted values of a column (cast to string first, so a
    /// numeric deployment/collection id still works).
    fn unique_strings(&self, actual_name: &str) -> Result<Vec<String>> {
        let series = self
            .frame
            .column(actual_name)?
            .as_materialized_series()
            .cast(&DataType::String)?;
        let mut out: Vec<String> = series
            .str()?
            .into_iter()
            .flatten()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .collect();
        out.sort();
        out.dedup();
        Ok(out)
    }

    /// Projects to choose from. Empty column → a single synthetic "all".
    pub fn projects(&self) -> Result<Vec<String>> {
        match self.actual("project") {
            Some(name) => self.unique_strings(name),
            None => Ok(vec![PROJECT_ALL.to_string()]),
        }
    }

    /// Collections + deployments available within a project (for the filters).
    pub fn project_summary(&self, project: &str) -> Result<(Vec<String>, Vec<String>)> {
        let mut lf = self.frame.clone().lazy();
        if project != PROJECT_ALL {
            if let Some(name) = self.actual("project") {
                lf = lf.filter(col(name).cast(DataType::String).eq(lit(project.to_string())));
            }
        }
        let scoped = Self::view(lf.collect().context("failed to scope project")?, self.cols.clone());
        let collections = scoped.actual("collection").map(|c| scoped.unique_strings(c)).transpose()?.unwrap_or_default();
        let deployments = scoped.actual("deployment").map(|c| scoped.unique_strings(c)).transpose()?.unwrap_or_default();
        Ok((collections, deployments))
    }

    pub fn has_taxonomy(&self) -> bool { self.actual("classcn").is_some() }

    /// The distinct values for one taxon level (`class`/`family`/`genus`/
    /// `species`) in scope, without the excluded species, after the filters for the
    /// levels *above* this one (so the dropdowns cascade: family narrows to the
    /// chosen class, genus to class+family, etc.). Empty values are dropped.
    pub fn taxonomy_values(
        &self,
        level: &str,
        project: &str,
        collections: &[String],
        deployments: &[String],
        taxon_filters: &[(String, Vec<String>)],
    ) -> Result<Vec<String>> {
        let Some(target_idx) = TAXON_ORDER.iter().position(|l| *l == level) else {
            return Ok(Vec::new());
        };
        let Some(actual) = taxon_level_col(level).and_then(|c| self.actual(c)).map(str::to_string) else {
            return Ok(Vec::new());
        };
        let mut lf = self.apply_excluded(self.scoped(project, collections, deployments));
        // Only apply filters for the levels above `level`.
        for (l, values) in taxon_filters {
            let idx = TAXON_ORDER.iter().position(|x| x == l);
            if matches!(idx, Some(i) if i < target_idx) {
                if let Some(col_name) = taxon_level_col(l).and_then(|c| self.actual(c)) {
                    if let Some(expr) = any_of(col_name, values) {
                        lf = lf.filter(expr);
                    }
                }
            }
        }
        let df = lf
            .select([col(&actual).cast(DataType::String).alias("v")])
            .collect()
            .context("failed to scope taxon values")?;
        let scoped = Self::view(df, [("v".to_string(), "v".to_string())].into());
        scoped.unique_strings("v")
    }

    /// Per-species counts, filtered. `sort_metric` is "detections" | "captures".
    /// Columns: `species`, `detections`, `captures` (when `event_id` exists), and
    /// the taxonomy fields (`classCN`, `orderCN`, `familyCN`, `genusCN`,
    /// `mazeScientificName`, `rank`) when the taglist columns are present.
    /// `taxon_filters` is a list of (level, values) on `class`/`family`/`genus`/
    /// `species` (AND across levels). The excluded species are left out; the
    /// page excludes the taglist's non-animals (`rank == "null"`) by default.
    pub fn species_stats(
        &self,
        project: &str,
        collections: &[String],
        deployments: &[String],
        sort_metric: &str,
        taxon_filters: &[(String, Vec<String>)],
    ) -> Result<DataFrame> {
        let species_col = self
            .actual("species")
            .ok_or_else(|| anyhow!("this CSV has no 'species' column"))?
            .to_string();

        let mut lf = self.apply_excluded(self.scoped(project, collections, deployments));

        // Drop null/empty species. Keep every species value the taglist provides
        // (incl. "Blank 无动物", "Human 人"); which to hide is the taxon filter's
        // job below, not something we hardcode.
        let sc = || col(&species_col).cast(DataType::String);
        lf = lf.filter(sc().is_not_null().and(sc().neq(lit(""))));

        // Taxon filter: keep only the selected class/family/genus/species
        // (AND across levels).
        for (level, values) in taxon_filters {
            if let Some(col_name) = taxon_level_col(level).and_then(|c| self.actual(c)) {
                if let Some(expr) = any_of(col_name, values) {
                    lf = lf.filter(expr);
                }
            }
        }

        let mut aggs = vec![len().alias("detections")];
        if let Some(event) = self.actual("event_id") {
            aggs.push(col(event).n_unique().alias("captures"));
        }
        // Taxonomy is functionally dependent on species — carry it via first().
        for (canonical, out) in TAXON_FIELDS {
            if let Some(actual) = self.actual(canonical) {
                aggs.push(col(actual).cast(DataType::String).first().alias(out));
            }
        }
        lf = lf.group_by([sc().alias("species")]).agg(aggs);

        let by = if sort_metric == "captures" && self.has_event_id() { "captures" } else { "detections" };
        // Ties by name, so equal counts keep one order from load to load.
        lf = lf.sort_by_exprs(
            [col(by), col("species")],
            SortMultipleOptions::default().with_order_descending_multi([true, false]),
        );
        lf.collect().context("species aggregation failed")
    }

    /// Apply the project + collection + deployment filters (shared scope).
    fn scoped(&self, project: &str, collections: &[String], deployments: &[String]) -> LazyFrame {
        let mut lf = self.frame.clone().lazy();
        if project != PROJECT_ALL {
            if let Some(name) = self.actual("project") {
                lf = lf.filter(col(name).cast(DataType::String).eq(lit(project.to_string())));
            }
        }
        if let Some(name) = self.actual("collection") {
            if let Some(expr) = any_of(name, collections) { lf = lf.filter(expr); }
        }
        if let Some(name) = self.actual("deployment") {
            if let Some(expr) = any_of(name, deployments) { lf = lf.filter(expr); }
        }
        lf
    }

    /// The file's own columns: a subset is a table as the file was, without
    /// what was derived or added here.
    fn original_columns(&self) -> Vec<Expr> {
        self.original.iter().map(|name| col(name.as_str())).collect()
    }

    /// A CSV of the rows for one species under the current filters — fed straight
    /// back through the time-analysis pipeline so a selected species can reuse
    /// the existing overview/detail/hour charts. All original columns are kept.
    /// A CSV of all rows under a project/collection/deployment scope (no species
    /// filter) — fed back through the time-analysis pipeline so the heavy
    /// deployment charts render only the selected scope, not the whole dataset.
    pub fn scoped_csv(
        &self,
        project: &str,
        collections: &[String],
        deployments: &[String],
    ) -> Result<String> {
        let mut df = self
            .scoped(project, collections, deployments)
            .select(self.original_columns())
            .collect()
            .context("failed to scope rows")?;
        if df.height() == 0 {
            bail!("no rows under the current scope");
        }
        let mut buffer = Vec::new();
        CsvWriter::new(&mut buffer).finish(&mut df).context("failed to serialize scoped subset")?;
        String::from_utf8(buffer).context("scoped subset was not valid UTF-8")
    }

    pub fn filtered_csv(
        &self,
        project: &str,
        collections: &[String],
        deployments: &[String],
        species: &str,
    ) -> Result<String> {
        let species_col = self
            .actual("species")
            .ok_or_else(|| anyhow!("this CSV has no 'species' column"))?
            .to_string();
        let lf = self
            .scoped(project, collections, deployments)
            .filter(col(&species_col).cast(DataType::String).eq(lit(species.to_string())))
            .select(self.original_columns());
        let mut df = lf.collect().context("failed to filter rows for species")?;
        if df.height() == 0 {
            bail!("no rows for species '{species}' under the current filters");
        }
        let mut buffer = Vec::new();
        CsvWriter::new(&mut buffer).finish(&mut df).context("failed to serialize species subset")?;
        String::from_utf8(buffer).context("species subset was not valid UTF-8")
    }

    pub fn has_map_columns(&self) -> bool {
        self.actual("latitude").is_some() && self.actual("longitude").is_some()
    }

    /// Average paired measurements, omitting Serval's (0, 0) placeholder.
    fn mean_coordinates(&self) -> (Expr, Expr) {
        let (Some(lat), Some(lon)) = (self.actual("latitude"), self.actual("longitude")) else {
            let absent = lit(NULL).cast(DataType::Float64);
            return (absent.clone(), absent);
        };
        let lat = col(lat).cast(DataType::Float64);
        let lon = col(lon).cast(DataType::Float64);
        let valid = lat.clone().is_not_null().and(lon.clone().is_not_null())
            .and(lat.clone().neq(lit(0.0)).or(lon.clone().neq(lit(0.0))));
        (lat.filter(valid.clone()).mean(), lon.filter(valid).mean())
    }

    /// Per-deployment rows for the spatial RAI map: deployment, lat, lon,
    /// camera_days, and the selected species' event count. All deployments in
    /// scope are returned (events = 0 where the species is absent) so they still
    /// contribute camera-days to a grid cell's RAI. Requires latitude/longitude
    /// columns; camera_days is optional (null when absent).
    pub fn deployment_points(
        &self,
        project: &str,
        collections: &[String],
        deployments: &[String],
        species: &str,
    ) -> Result<DataFrame> {
        let dep = self.actual("deployment").ok_or_else(|| anyhow!("no 'deployment' column"))?.to_string();
        if !self.has_map_columns() {
            bail!("deployment points need latitude and longitude columns");
        }
        let (lat, lon) = self.mean_coordinates();
        let species_col = self.actual("species").ok_or_else(|| anyhow!("no 'species' column"))?.to_string();

        // Every deployment in scope + its coordinates and camera days.
        let mut aggs = vec![
            lat.alias("lat"),
            lon.alias("lon"),
        ];
        aggs.push(match self.actual("camera_days") {
            Some(days) => col(days).cast(DataType::Float64).max().alias("camera_days"),
            None => lit(NULL).cast(DataType::Float64).alias("camera_days"),
        });
        let deps = self
            .scoped(project, collections, deployments)
            .group_by([col(&dep).cast(DataType::String).alias("deployment")])
            .agg(aggs);

        // Species event (or detection) count per deployment.
        let event_expr = match self.actual("event_id") {
            Some(event) => col(event).n_unique().alias("events"),
            None => len().alias("events"),
        };
        let events = self
            .scoped(project, collections, deployments)
            .filter(col(&species_col).cast(DataType::String).eq(lit(species.to_string())))
            .group_by([col(&dep).cast(DataType::String).alias("deployment")])
            .agg([event_expr]);

        deps.join(events, [col("deployment")], [col("deployment")], JoinArgs::new(JoinType::Left))
            .with_column(col("events").fill_null(lit(0)).cast(DataType::Int64))
            .collect()
            .context("failed to build deployment points")
    }

    /// Overall activity-by-hour for one species: a 24-row table (`hour`,
    /// `hour_label`, `event_count`, `deployment="activity"`). The value is the
    /// number of **independent events** (distinct `event_id`) whose first
    /// detection falls in that hour — not media rows — so a burst of frames for
    /// one animal counts once. Without an `event_id` column it falls back to
    /// media rows per hour. Hours with no activity are kept (zero-filled).
    pub fn activity_by_hour(
        &self,
        project: &str,
        collections: &[String],
        deployments: &[String],
        species: &str,
    ) -> Result<DataFrame> {
        let species_col = self.actual("species").ok_or_else(|| anyhow!("no 'species' column"))?.to_string();

        let lf = self
            .scoped(project, collections, deployments)
            .filter(col(&species_col).cast(DataType::String).eq(lit(species.to_string())));

        let mut sel = Vec::new();
        for key in ["datetime", "xmp_update_datetime", "event_id"] {
            if let Some(name) = self.actual(key) {
                sel.push(col(name).alias(key));
            }
        }
        if !self.has_time_columns {
            bail!("missing required time column 'datetime' or 'xmp_update_datetime'");
        }
        let df = lf.select(sel).collect().context("failed to gather activity rows")?;
        let time = TimeColumns::find(|name| df.get_column_index(name));
        let times = frame_times(&df, &time)?;
        let mut counts = [0i64; 24];
        if let Ok(event) = df.column("event_id") {
            let mut earliest: HashMap<&str, NaiveDateTime> = HashMap::new();
            for (time, id) in times.into_iter().zip(event.str()?) {
                if let (Ok(at), Some(id)) = (time, id) {
                    earliest.entry(id).and_modify(|cur| *cur = (*cur).min(at)).or_insert(at);
                }
            }
            for at in earliest.into_values() {
                counts[at.hour() as usize] += 1;
            }
        } else {
            for at in times.into_iter().flatten() {
                counts[at.hour() as usize] += 1;
            }
        }

        let hours: Vec<i32> = (0..24).collect();
        let labels: Vec<String> = (0..24).map(|h| format!("{h:02}:00")).collect();
        let events: Vec<i64> = counts.to_vec();
        let deployment: Vec<&str> = vec!["activity"; 24];
        df!(
            "hour" => hours,
            "hour_label" => labels,
            "event_count" => events,
            "deployment" => deployment,
        )
        .context("failed to build activity-by-hour table")
    }
}

/// Write `added(key)` over column `canonical` wherever it has a value, keyed
/// by column `key`; elsewhere the column keeps its own value. A missing column
/// is added (as `added_name`) only when something is added to it.
fn fill_column(
    frame: &mut DataFrame,
    cols: &mut HashMap<String, String>,
    key: &str,
    canonical: &str,
    added_name: &str,
    added: impl Fn(&str) -> Option<String>,
) -> Result<()> {
    let keys = frame.column(key)?.as_materialized_series().cast(&DataType::String)?;
    let keys = keys.str()?;
    let values: Vec<Option<String>> = keys.into_iter().map(|k| k.and_then(&added)).collect();
    let name = match cols.get(canonical) {
        Some(name) => name.clone(),
        None if values.iter().any(Option::is_some) => {
            cols.insert(canonical.to_string(), added_name.to_string());
            added_name.to_string()
        }
        None => return Ok(()),
    };
    let merged: Vec<Option<String>> = match frame.column(&name) {
        Ok(own) => {
            let own = own.as_materialized_series().cast(&DataType::String)?;
            let own = own.str()?;
            values.into_iter().zip(own).map(|(add, own)| add.or_else(|| own.map(str::to_string))).collect()
        }
        Err(_) => values,
    };
    frame.with_column(Series::new(name.as_str().into(), merged))?;
    Ok(())
}

/// Taxon levels in hierarchy order (drives the cascading dropdowns).
const TAXON_ORDER: [&str; 5] = ["class", "order", "family", "genus", "species"];

/// Level key → canonical (lowercased) column name.
fn taxon_level_col(level: &str) -> Option<&'static str> {
    match level {
        "class" => Some("classcn"),
        "order" => Some("ordercn"),
        "family" => Some("familycn"),
        "genus" => Some("genuscn"),
        "species" => Some("species"),
        _ => None,
    }
}

/// `col == v0 OR col == v1 ...` (values cast to string). None if no values.
fn any_of(col_name: &str, values: &[String]) -> Option<Expr> {
    let values: Vec<&String> = values.iter().filter(|value| !value.is_empty()).collect();
    let (first, rest) = values.split_first()?;
    let c = || col(col_name).cast(DataType::String);
    let mut expr = c().eq(lit((*first).clone()));
    for value in rest {
        expr = expr.or(c().eq(lit((*value).clone())));
    }
    Some(expr)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CSV: &str = "\
project,collection,deployment,species,event_id,path,datetime
maze,c1,dep1,岩羊,e1,a/1.jpg,2026-01-01 08:00:00
maze,c1,dep1,岩羊,e1,a/2.jpg,2026-01-01 08:00:05
maze,c1,dep1,岩羊,e2,a/3.jpg,2026-01-02 09:00:00
maze,c1,dep2,赤狐,e3,b/1.jpg,2026-01-01 20:00:00
maze,c2,dep3,岩羊,e4,c/1.jpg,2026-01-03 07:00:00
maze,c2,dep3,Blank,e5,c/2.jpg,2026-01-03 07:01:00
other,c9,dep9,赤狐,e9,d/1.jpg,2026-01-01 10:00:00
";

    fn hours(df: &DataFrame) -> Vec<i64> {
        df.column("event_count").unwrap().i64().unwrap().into_no_null_iter().collect()
    }

    #[test]
    fn activity_reads_every_datetime_format_the_time_analysis_does() {
        // Excel writes "2026/1/14 9:38": one-digit hours, no seconds.
        let csv = "species,path,datetime\n\
            Fox,a/1.jpg,2026/1/14 9:38\n\
            Fox,a/2.jpg,2026-01-14 21:05:00\n\
            Fox,a/3.jpg,2026-01-14T07:00:00+08:00\n\
            Fox,a/4.jpg,not a time\n";
        let sd = SpeciesData::from_csv_text(csv).unwrap();
        let counts = hours(&sd.activity_by_hour("__all__", &[], &[], "Fox").unwrap());
        assert_eq!((counts[9], counts[21], counts[7]), (1, 1, 1));
        assert_eq!(counts.iter().sum::<i64>(), 3);
    }

    #[test]
    fn date_range_compares_times_not_text() {
        let csv = "species,path,datetime\n\
            Fox,a/1.jpg,2026/9/1 8:00\n\
            Fox,a/2.jpg,2026/10/1 9:38\n\
            Fox,a/3.jpg,2026-01-14 21:05:00\n\
            Fox,a/4.jpg,not a time\n";
        let sd = SpeciesData::from_csv_text(csv).unwrap();
        assert_eq!(sd.datetime_range(), ("2026-01-14".to_string(), "2026-10-01".to_string()));
    }

    #[test]
    fn equal_counts_are_ordered_by_name() {
        let csv = "species,path\nWolf,a/1.jpg\nBear,a/2.jpg\nFox,a/3.jpg\nFox,a/4.jpg\nAnt,a/5.jpg\n";
        let sd = SpeciesData::from_csv_text(csv).unwrap();
        for _ in 0..5 {
            let table = sd.species_stats("__all__", &[], &[], "detections", &[]).unwrap();
            let names: Vec<String> =
                table.column("species").unwrap().str().unwrap().into_no_null_iter().map(String::from).collect();
            assert_eq!(names, ["Fox", "Ant", "Bear", "Wolf"]);
        }
    }

    #[test]
    fn an_event_counts_at_its_earliest_time_not_its_first_in_text_order() {
        // As text "2026/1/14 10:02" sorts before "2026/1/14 9:38".
        let csv = "species,event_id,path,datetime\n\
            Fox,e1,a/1.jpg,2026/1/14 10:02\n\
            Fox,e1,a/2.jpg,2026/1/14 9:38\n";
        let sd = SpeciesData::from_csv_text(csv).unwrap();
        let counts = hours(&sd.activity_by_hour("__all__", &[], &[], "Fox").unwrap());
        assert_eq!((counts[9], counts[10]), (1, 0));
    }

    #[test]
    fn aggregates_detections_and_captures() {
        let sd = SpeciesData::from_csv_text(CSV).unwrap();
        assert!(sd.has_species() && sd.has_event_id());
        assert_eq!(sd.projects().unwrap(), vec!["maze".to_string(), "other".to_string()]);

        // project "maze": 岩羊 detections = 4 rows (2x e1 + e2 + e4), captures =
        // {e1,e2,e4} = 3. All species kept (Blank NOT dropped — refining is a UI
        // filter): {岩羊(4), 赤狐(1), Blank(1)}, 岩羊 on top by detections.
        let stats = sd.species_stats("maze", &[], &[], "detections", &[]).unwrap();
        assert_eq!(stats.height(), 3);
        let species: Vec<&str> = stats.column("species").unwrap().str().unwrap().into_iter().flatten().collect();
        assert_eq!(species[0], "岩羊");
        assert!(species.contains(&"Blank"));
        let det: Vec<u32> = stats.column("detections").unwrap().u32().unwrap().into_iter().flatten().collect();
        assert_eq!(det[0], 4);
        let cap: Vec<u32> = stats.column("captures").unwrap().u32().unwrap().into_iter().flatten().collect();
        assert_eq!(cap[0], 3);
    }

    const CSV_MAP: &str = "\
deployment,species,event_id,latitude,longitude,camera_days
dep1,岩羊,e1,34.5,101.2,30
dep1,岩羊,e2,34.5,101.2,30
dep1,赤狐,e3,34.5,101.2,30
dep2,岩羊,e4,34.6,101.3,20
dep3,赤狐,e5,34.7,101.4,25
";

    #[test]
    fn every_column_is_read_as_text() {
        // Leading zeros survive, and text after the first rows of a numeric-
        // looking column does not fail the read.
        let mut csv = String::from("deployment,species,individual\n");
        for row in 0..300 {
            csv.push_str(&format!("00{},岩羊,{row}\n", row % 2 + 1));
        }
        csv.push_str("001,岩羊,SL-07\n");
        let sd = SpeciesData::from_csv_text(&csv).unwrap();
        assert_eq!(sd.row_count(), 301);
        assert_eq!(sd.unique_strings("deployment").unwrap(), vec!["001".to_string(), "002".to_string()]);
    }

    #[test]
    fn deployment_points_for_rai() {
        let sd = SpeciesData::from_csv_text(CSV_MAP).unwrap();
        assert!(sd.has_map_columns());
        // 岩羊: dep1 {e1,e2}=2 events, dep2 {e4}=1, dep3 absent -> 0 (but still listed
        // with its camera_days, so it contributes to a cell's RAI denominator).
        let df = sd.deployment_points(PROJECT_ALL, &[], &[], "岩羊").unwrap();
        assert_eq!(df.height(), 3);
        let dep = df.column("deployment").unwrap().str().unwrap();
        let ev = df.column("events").unwrap().i64().unwrap();
        let cd = df.column("camera_days").unwrap().f64().unwrap();
        let lat = df.column("lat").unwrap().f64().unwrap();
        let mut m = std::collections::HashMap::new();
        for i in 0..df.height() {
            m.insert(dep.get(i).unwrap().to_string(), (ev.get(i).unwrap(), cd.get(i).unwrap(), lat.get(i).unwrap()));
        }
        assert_eq!(m["dep1"], (2, 30.0, 34.5));
        assert_eq!(m["dep2"], (1, 20.0, 34.6));
        assert_eq!(m["dep3"], (0, 25.0, 34.7));
    }

    #[test]
    fn filters_by_collection() {
        let sd = SpeciesData::from_csv_text(CSV).unwrap();
        let (collections, deployments) = sd.project_summary("maze").unwrap();
        assert_eq!(collections, vec!["c1".to_string(), "c2".to_string()]);
        assert_eq!(deployments, vec!["dep1".to_string(), "dep2".to_string(), "dep3".to_string()]);
        // only c2 (dep3): 岩羊 1 (e4) + Blank 1 (e8) — both kept now.
        let stats = sd.species_stats("maze", &["c2".to_string()], &[], "detections", &[]).unwrap();
        assert_eq!(stats.height(), 2);
        let det: Vec<u32> = stats.column("detections").unwrap().u32().unwrap().into_iter().flatten().collect();
        assert_eq!(det, vec![1, 1]);
    }

    fn strings(df: &DataFrame, name: &str) -> Vec<Option<String>> {
        df.column(name).unwrap().str().unwrap().into_iter().map(|v| v.map(String::from)).collect()
    }

    #[test]
    fn a_table_without_deployments_takes_them_from_the_path() {
        // With the BOM Serval writes in front of the first header.
        let csv = "\u{feff}path,species,datetime\n\
            D:/survey/c1/dep1/IMG_1.jpg,Fox,2026-01-01 08:00:00\n\
            D:/survey/c1/dep2/IMG_2.jpg,Fox,2026-01-01 09:00:00\n\
            D:/survey/c2/dep3/IMG_3.jpg,Wolf,2026-01-01 10:00:00\n";
        let mut sd = SpeciesData::from_csv_text(csv).unwrap();
        sd.derive_deployment(-1).unwrap();
        assert_eq!(sd.project_summary(PROJECT_ALL).unwrap().1, ["dep1", "dep2", "dep3"]);
        // A level asked for wins over the detected one.
        let mut by_collection = SpeciesData::from_csv_text(csv).unwrap();
        by_collection.derive_deployment(2).unwrap();
        assert_eq!(by_collection.project_summary(PROJECT_ALL).unwrap().1, ["c1", "c2"]);
        // A subset is the file as it was: no derived column.
        let subset = sd.filtered_csv(PROJECT_ALL, &[], &["dep1".to_string()], "Fox").unwrap();
        assert!(subset.starts_with("path,species,datetime\n"), "{subset}");
        assert_eq!(subset.lines().count(), 2);
    }

    #[test]
    fn coordinates_ignore_placeholders_and_keep_equator_sites() {
        let csv = "deployment,species,latitude,longitude\nA,Fox,0,0\nA,Fox,0,42\nA,Fox,10,\n";
        let data = SpeciesData::from_csv_text(csv).unwrap();
        let sites = data.deployment_points(PROJECT_ALL, &[], &[], "Fox").unwrap();
        assert_eq!(sites.column("lat").unwrap().f64().unwrap().get(0), Some(0.0));
        assert_eq!(sites.column("lon").unwrap().f64().unwrap().get(0), Some(42.0));
    }

    #[test]
    fn added_deployment_info_fills_and_replaces_the_tables_own() {
        // dep1 has per-file GPS; dep2 none; no camera_days at all.
        let csv = "deployment,species,event_id,latitude,longitude\n\
            dep1,Fox,e1,34.0,101.0\n\
            dep1,Fox,e2,34.2,101.2\n\
            dep2,Fox,e3,,\n";
        let mut sd = SpeciesData::from_csv_text(csv).unwrap();
        let own = sd.deployment_overview().unwrap();
        assert_eq!(own.column("latitude").unwrap().f64().unwrap().get(0), Some(34.1));
        assert_eq!(own.column("latitude").unwrap().f64().unwrap().get(1), None);
        assert_eq!(own.column("camera_days").unwrap().f64().unwrap().get(0), None);

        sd.set_deployment_info(vec![
            DeploymentInfo { deployment: "dep2".into(), latitude: Some(35.5), longitude: Some(102.5), camera_days: Some(40.0) },
            DeploymentInfo { deployment: "dep1".into(), latitude: None, longitude: None, camera_days: Some(10.0) },
            DeploymentInfo { deployment: "elsewhere".into(), latitude: Some(1.0), longitude: Some(1.0), camera_days: None },
        ])
        .unwrap();
        // Rows come out of a group-by in no set order: find them by name.
        let value = |points: &DataFrame, deployment: &str, name: &str| {
            let at = strings(points, "deployment").iter().position(|d| d.as_deref() == Some(deployment)).unwrap();
            points.column(name).unwrap().f64().unwrap().get(at)
        };
        let points = sd.deployment_points(PROJECT_ALL, &[], &[], "Fox").unwrap();
        let get = |deployment: &str, name: &str| value(&points, deployment, name);
        // dep1 keeps its GPS and gains camera days; dep2 is all added.
        assert_eq!((get("dep1", "lat"), get("dep1", "camera_days")), (Some(34.1), Some(10.0)));
        assert_eq!(
            (get("dep2", "lat"), get("dep2", "lon"), get("dep2", "camera_days")),
            (Some(35.5), Some(102.5), Some(40.0))
        );
        // The overview still reports the table's own values.
        assert_eq!(sd.deployment_overview().unwrap().column("camera_days").unwrap().f64().unwrap().get(0), None);

        // Replacing the info takes the old away.
        sd.set_deployment_info(Vec::new()).unwrap();
        let points = sd.deployment_points(PROJECT_ALL, &[], &[], "Fox").unwrap();
        assert_eq!(value(&points, "dep2", "camera_days"), None);
    }

    #[test]
    fn a_table_without_coordinates_gets_a_map_from_added_info() {
        let csv = "deployment,species\ndep1,Fox\n";
        let mut sd = SpeciesData::from_csv_text(csv).unwrap();
        assert!(!sd.has_map_columns());
        sd.set_deployment_info(vec![DeploymentInfo {
            deployment: "dep1".into(),
            latitude: Some(30.0),
            longitude: Some(100.0),
            camera_days: None,
        }])
        .unwrap();
        assert!(sd.has_map_columns());
    }

    #[test]
    fn added_taxonomy_fills_the_species_table() {
        let csv = "species,event_id\n\
            Blue sheep 岩羊,e1\n\
            Blue sheep 岩羊,e2\n\
            Blank 无动物,e3\n\
            Mystery,e4\n";
        let mut sd = SpeciesData::from_csv_text(csv).unwrap();
        assert!(!sd.has_taxonomy());
        sd.set_taxonomy(vec![
            TaxonInfo {
                species: "Blue sheep 岩羊".into(),
                scientific_name: Some("Pseudois nayaur".into()),
                class: Some("哺乳纲".into()),
                order: Some("偶蹄目".into()),
                family: Some("牛科".into()),
                genus: Some("岩羊属".into()),
                rank: Some("species".into()),
                national_key: Some("II".into()),
                ..Default::default()
            },
            TaxonInfo { species: "Blank 无动物".into(), rank: Some("null".into()), ..Default::default() },
        ])
        .unwrap();
        assert!(sd.has_taxonomy());
        sd.set_excluded(vec!["Blank 无动物".into()]);
        let stats = sd.species_stats(PROJECT_ALL, &[], &[], "detections", &[]).unwrap();
        // Blank is excluded; Mystery stays, without taxonomy.
        assert_eq!(strings(&stats, "species"), [Some("Blue sheep 岩羊".into()), Some("Mystery".into())]);
        assert_eq!(strings(&stats, "classCN"), [Some("哺乳纲".into()), None]);
        assert_eq!(strings(&stats, "mazeScientificName")[0].as_deref(), Some("Pseudois nayaur"));
        let classes = sd.taxonomy_values("class", PROJECT_ALL, &[], &[], &[]).unwrap();
        assert_eq!(classes, ["哺乳纲"]);
        assert_eq!(strings(&stats, "protectLevelNationalKey"), [Some("II".into()), None]);
    }

    #[test]
    fn excluded_species_leave_the_counts_but_not_the_map() {
        let csv = "species,deployment,latitude,longitude,camera_days\n\
            Blank 无动物,d1,30,90,10\n\
            Blank 无动物,d2,30.1,90.1,20\n\
            Fox,d1,30,90,10\n";
        let mut sd = SpeciesData::from_csv_text(csv).unwrap();
        sd.set_excluded(vec!["Blank 无动物".into()]);
        let stats = sd.species_stats(PROJECT_ALL, &[], &[], "detections", &[]).unwrap();
        assert_eq!(strings(&stats, "species"), [Some("Fox".into())]);
        // d2 has only the excluded species, and its camera days still count.
        let points = sd.deployment_points(PROJECT_ALL, &[], &[], "Fox").unwrap();
        assert_eq!(points.height(), 2);
        sd.set_excluded(Vec::new());
        let stats = sd.species_stats(PROJECT_ALL, &[], &[], "detections", &[]).unwrap();
        assert_eq!(stats.height(), 2);
    }
}
