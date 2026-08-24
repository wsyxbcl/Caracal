use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};
#[cfg(not(target_arch = "wasm32"))]
use std::fs::File;
use std::io::{Cursor, Read, Seek};
#[cfg(not(target_arch = "wasm32"))]
use std::path::Path;
use std::path::PathBuf;

use anyhow::{Context, Result, anyhow, bail};
use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveDateTime, Timelike};
#[cfg(not(target_arch = "wasm32"))]
use clap::ValueEnum;
use polars::prelude::*;
use polars_io::mmap::MmapBytesReader;
use polars_io::prelude::{CsvReadOptions, SerReader};

#[cfg_attr(not(target_arch = "wasm32"), derive(ValueEnum))]
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub enum OverviewBucket {
    Day,
    Week,
    Month,
}

impl OverviewBucket {
    pub const ALL: [OverviewBucket; 3] = [
        OverviewBucket::Day,
        OverviewBucket::Week,
        OverviewBucket::Month,
    ];

    pub fn slug(self) -> &'static str {
        match self {
            OverviewBucket::Day => "day",
            OverviewBucket::Week => "week",
            OverviewBucket::Month => "month",
        }
    }

    #[cfg_attr(target_arch = "wasm32", allow(dead_code))]
    pub fn axis_label(self) -> &'static str {
        match self {
            OverviewBucket::Day => "Day",
            OverviewBucket::Week => "Week start",
            OverviewBucket::Month => "Month start",
        }
    }

    #[cfg_attr(target_arch = "wasm32", allow(dead_code))]
    pub fn display_name(self) -> &'static str {
        match self {
            OverviewBucket::Day => "daily",
            OverviewBucket::Week => "weekly",
            OverviewBucket::Month => "monthly",
        }
    }
}

#[derive(Clone, Debug)]
pub struct DeploymentSummary {
    pub deployment: String,
    pub order: usize,
    pub event_count: usize,
    pub first_seen: NaiveDateTime,
    pub last_seen: NaiveDateTime,
    pub media_counts: BTreeMap<String, usize>,
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub has_gps: bool,
}

impl DeploymentSummary {
    pub fn media_breakdown(&self) -> String {
        self.media_counts
            .iter()
            .map(|(kind, count)| format!("{kind} {count}"))
            .collect::<Vec<_>>()
            .join(", ")
    }
}

#[derive(Clone)]
pub struct PreparedData {
    #[cfg_attr(target_arch = "wasm32", allow(dead_code))]
    pub csv_path: PathBuf,
    pub min_timestamp: NaiveDateTime,
    pub max_timestamp: NaiveDateTime,
    pub deployments: Vec<DeploymentSummary>,
    pub events: DataFrame,
    pub detail_tables: BTreeMap<String, DataFrame>,
    pub overview_tables: BTreeMap<OverviewBucket, DataFrame>,
    pub hour_heatmap: DataFrame,
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub deployment_source: DeploymentSource,
}

/// How the deployment for each row was determined. When the CSV has no
/// `deployment` column (e.g. a Serval `tags.csv`), the deployment is derived
/// from a directory level of the `path` column; this records which level was
/// used so the UI can let the user pick a different one.
#[derive(Clone, Debug)]
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
pub struct DeploymentSource {
    /// True when the deployment was derived from `path` rather than a column.
    pub from_path: bool,
    /// The path split index actually used (1-based, only when `from_path`).
    pub path_index: Option<i32>,
    /// The auto-detected guess, if any (only when `from_path`).
    pub detected_path_index: Option<i32>,
    /// Selectable directory levels of a sample path, in split-index order
    /// starting at index 1 (only when `from_path`).
    pub path_levels: Vec<String>,
}

impl DeploymentSource {
    fn from_column() -> Self {
        Self {
            from_path: false,
            path_index: None,
            detected_path_index: None,
            path_levels: Vec::new(),
        }
    }

    fn from_path(chosen: i32, detected: Option<i32>, path_levels: Vec<String>) -> Self {
        Self {
            from_path: true,
            path_index: Some(chosen),
            detected_path_index: detected,
            path_levels,
        }
    }
}

impl PreparedData {
    #[cfg(not(target_arch = "wasm32"))]
    pub fn load(csv_path: &Path) -> Result<Self> {
        let file = File::open(csv_path)
            .with_context(|| format!("failed to open CSV at {}", csv_path.display()))?;
        Self::from_reader(file, csv_path.to_path_buf(), None)
    }

    /// Parse CSV text. `deploy_path_index` overrides the deployment path level
    /// when the CSV has no `deployment` column; pass `None` to auto-detect.
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub fn from_csv_text(csv_content: &str, deploy_path_index: Option<i32>) -> Result<Self> {
        Self::from_reader(
            Cursor::new(csv_content.as_bytes()),
            PathBuf::from("uploaded.csv"),
            deploy_path_index,
        )
    }

    /// Inspect a CSV's `path` column so the UI can offer manual
    /// deployment-path-level selection when automatic derivation fails. Errors
    /// only when there is no usable `path` column at all (then the caller should
    /// ask the user to add a `deployment` column instead).
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub fn probe_deploy_path(csv_content: &str) -> Result<DeployPathProbe> {
        let (frame, indices) = parse_frame(Cursor::new(csv_content.as_bytes()))?;
        if indices.deployment.is_some() {
            return Ok(DeployPathProbe {
                has_deployment_column: true,
                path_levels: Vec::new(),
                detected_path_index: None,
            });
        }

        let paths = column_string_values(&frame, indices.path)?;
        let sample = paths
            .iter()
            .find(|value| !value.trim().is_empty())
            .cloned()
            .ok_or_else(|| {
                anyhow!("cannot derive deployment: no 'deployment' column and the 'path' column is empty")
            })?;
        let path_levels = get_path_levels(sample.clone());
        if path_levels.is_empty() {
            bail!(
                "cannot derive deployment from path '{sample}': expected at least one directory level before the file name"
            );
        }
        let detected =
            detect_deployment_path_index(paths.iter().filter(|value| !value.trim().is_empty()));
        Ok(DeployPathProbe {
            has_deployment_column: false,
            path_levels,
            detected_path_index: detected,
        })
    }

    fn from_reader<R>(
        reader: R,
        csv_path: PathBuf,
        deploy_path_index: Option<i32>,
    ) -> Result<Self>
    where
        R: Read + Seek + Send + Sync + MmapBytesReader,
    {
        let (frame, indices) = parse_frame(reader)?;
        let (row_deployments, deployment_source) =
            resolve_deployments(&frame, &indices, deploy_path_index)?;
        let mut rows = Vec::with_capacity(frame.height());

        for (row_index, deployment) in row_deployments.into_iter().enumerate() {
            rows.push(EventRow::from_dataframe_row(
                &frame, &indices, deployment, row_index,
            )?);
        }

        if rows.is_empty() {
            bail!("the input CSV does not contain any rows");
        }

        let min_timestamp = rows
            .iter()
            .map(|row| row.timestamp)
            .min()
            .expect("rows checked non-empty");
        let max_timestamp = rows
            .iter()
            .map(|row| row.timestamp)
            .max()
            .expect("rows checked non-empty");

        let deployments = summarize_rows(&rows);

        let order_map = deployments
            .iter()
            .map(|deployment| (deployment.deployment.clone(), deployment.order))
            .collect::<HashMap<_, _>>();

        rows.sort_by(|left, right| {
            order_map[&left.deployment]
                .cmp(&order_map[&right.deployment])
                .then_with(|| left.timestamp.cmp(&right.timestamp))
                .then_with(|| left.media_type.cmp(&right.media_type))
        });

        let events = build_events_table(&rows, &order_map)?;
        let detail_tables = build_detail_tables(&rows, &deployments)?;
        let hour_heatmap = build_hour_heatmap(&rows, &deployments, &order_map)?;

        let mut overview_tables = BTreeMap::new();
        for bucket in OverviewBucket::ALL {
            overview_tables.insert(
                bucket,
                build_overview_table(
                    bucket,
                    &rows,
                    &deployments,
                    &order_map,
                    min_timestamp,
                    max_timestamp,
                )?,
            );
        }

        Ok(Self {
            csv_path,
            min_timestamp,
            max_timestamp,
            deployments,
            events,
            detail_tables,
            overview_tables,
            hour_heatmap,
            deployment_source,
        })
    }

    pub fn default_deployment(&self) -> &str {
        &self.deployments[0].deployment
    }

    pub fn deployment_summary(&self, deployment: &str) -> Result<&DeploymentSummary> {
        self.deployments
            .iter()
            .find(|item| item.deployment == deployment)
            .ok_or_else(|| anyhow!("unknown deployment: {deployment}"))
    }

    pub fn detail_table(&self, deployment: &str) -> Result<&DataFrame> {
        self.detail_tables
            .get(deployment)
            .ok_or_else(|| anyhow!("unknown deployment: {deployment}"))
    }

    pub fn overview_table(&self, bucket: OverviewBucket) -> Result<&DataFrame> {
        self.overview_tables
            .get(&bucket)
            .ok_or_else(|| anyhow!("missing overview table for {}", bucket.slug()))
    }
}

#[derive(Clone, Debug)]
struct EventRow {
    deployment: String,
    timestamp: NaiveDateTime,
    path: String,
    media_type: String,
    media_family: String,
    has_gps: bool,
}

impl EventRow {
    fn from_dataframe_row(
        frame: &DataFrame,
        indices: &ColumnIndices,
        deployment: String,
        row_index: usize,
    ) -> Result<Self> {
        let row_number = row_index + 2;

        let timestamp = parse_effective_timestamp(frame, indices, row_index, row_number)?;
        let path = optional_trimmed_string(frame, indices.path, row_index)?.unwrap_or_default();
        let media_type = indices
            .media_type
            .map(|index| optional_trimmed_string(frame, index, row_index))
            .transpose()?
            .flatten()
            .as_deref()
            .map(normalize_media_type)
            .unwrap_or_else(|| infer_media_type_from_path(&path));
        let media_family = media_family(&media_type, &path).to_string();

        let latitude = read_gps_value(frame, indices.latitude, row_index)?;
        let longitude = read_gps_value(frame, indices.longitude, row_index)?;
        let has_gps = latitude.is_some_and(|value| value != 0.0)
            && longitude.is_some_and(|value| value != 0.0);

        Ok(Self {
            deployment,
            timestamp,
            path,
            media_type,
            media_family,
            has_gps,
        })
    }
}

/// Reads an optional latitude/longitude cell as a coordinate. Empty or
/// unparseable cells are treated as absent (`None`), which callers read as
/// "no GPS" rather than as a zero coordinate.
fn read_gps_value(
    frame: &DataFrame,
    column_index: Option<usize>,
    row_index: usize,
) -> Result<Option<f64>> {
    let Some(column_index) = column_index else {
        return Ok(None);
    };
    Ok(optional_trimmed_string(frame, column_index, row_index)?
        .and_then(|value| value.parse::<f64>().ok()))
}

fn summarize_rows(rows: &[EventRow]) -> Vec<DeploymentSummary> {
    let mut stats = HashMap::<String, DeploymentAccumulator>::new();
    for row in rows {
        let entry = stats
            .entry(row.deployment.clone())
            .or_insert_with(|| DeploymentAccumulator::new(row.timestamp));
        entry.record(row.timestamp, &row.media_family, row.has_gps);
    }

    let mut deployments = stats
        .into_iter()
        .map(|(deployment, stat)| DeploymentSummary {
            deployment,
            order: 0,
            event_count: stat.event_count,
            first_seen: stat.first_seen,
            last_seen: stat.last_seen,
            media_counts: stat.media_counts,
            has_gps: stat.has_gps,
        })
        .collect::<Vec<_>>();

    deployments
        .sort_by(|left, right| compare_deployment_names(&left.deployment, &right.deployment));

    for (order, deployment) in deployments.iter_mut().enumerate() {
        deployment.order = order;
    }

    deployments
}

#[derive(Clone, Copy, Debug)]
struct ColumnIndices {
    path: usize,
    deployment: Option<usize>,
    datetime: usize,
    xmp_update_datetime: Option<usize>,
    media_type: Option<usize>,
    latitude: Option<usize>,
    longitude: Option<usize>,
}

impl ColumnIndices {
    fn from_dataframe(frame: &DataFrame) -> Result<Self> {
        let path = frame
            .get_column_index("path")
            .context("missing required column 'path'")?;
        let deployment = frame.get_column_index("deployment");
        let datetime = frame
            .get_column_index("datetime")
            .context("missing required column 'datetime'")?;
        let xmp_update_datetime = frame.get_column_index("xmp_update_datetime");
        let media_type = frame.get_column_index("media_type");
        let latitude = frame.get_column_index("latitude");
        let longitude = frame.get_column_index("longitude");

        Ok(Self {
            path,
            deployment,
            datetime,
            xmp_update_datetime,
            media_type,
            latitude,
            longitude,
        })
    }
}

/// Available deployment path levels for a CSV, used to offer manual selection
/// when automatic derivation fails.
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
pub struct DeployPathProbe {
    /// The CSV already has a `deployment` column, so no path level is needed.
    pub has_deployment_column: bool,
    /// Directory levels of a sample path, 1-based when presented to the user.
    pub path_levels: Vec<String>,
    /// The auto-detected best guess, if any.
    pub detected_path_index: Option<i32>,
}

/// Read a CSV into a normalized frame plus its resolved column indices.
fn parse_frame<R>(reader: R) -> Result<(DataFrame, ColumnIndices)>
where
    R: Read + Seek + Send + Sync + MmapBytesReader,
{
    // Every column is read as text, as Serval reads `tags.csv`: inference
    // would turn `001` into 1 and could fail on a column that is numeric only
    // in its first rows. Columns that need numbers parse them per cell.
    let frame = CsvReadOptions::default()
        .with_has_header(true)
        .with_infer_schema_length(Some(0))
        .into_reader_with_file_handle(reader)
        .finish()
        .context("failed to read CSV with Polars")?;
    let frame = normalize_frame_headers(frame)?;
    let indices = ColumnIndices::from_dataframe(&frame)?;
    Ok((frame, indices))
}

/// Determine each row's deployment. When the CSV has a `deployment` column it
/// is used directly; otherwise the deployment is derived from a directory level
/// of the `path` column (Serval `tags.csv` style). `override_index` forces a
/// specific 1-based path level; `None` auto-detects with a sensible fallback.
fn resolve_deployments(
    frame: &DataFrame,
    indices: &ColumnIndices,
    override_index: Option<i32>,
) -> Result<(Vec<String>, DeploymentSource)> {
    if let Some(deployment_index) = indices.deployment {
        let mut deployments = Vec::with_capacity(frame.height());
        for row_index in 0..frame.height() {
            let row_number = row_index + 2;
            deployments.push(required_trimmed_string(
                frame,
                deployment_index,
                row_index,
                "deployment",
                row_number,
            )?);
        }
        return Ok((deployments, DeploymentSource::from_column()));
    }

    let paths = column_string_values(frame, indices.path)?;
    let sample = paths
        .iter()
        .find(|value| !value.trim().is_empty())
        .cloned()
        .ok_or_else(|| {
            anyhow!("cannot derive deployment: no 'deployment' column and the 'path' column is empty")
        })?;
    let path_levels = get_path_levels(sample.clone());
    if path_levels.is_empty() {
        bail!(
            "cannot derive deployment from path '{sample}': expected at least one directory level before the file name"
        );
    }

    let max = path_levels.len() as i32;
    let detected = detect_deployment_path_index(paths.iter().filter(|value| !value.trim().is_empty()));
    // Prefer the caller's choice, then the auto guess, then the directory just
    // above the file name as a last resort.
    let chosen = override_index
        .filter(|index| (1..=max).contains(index))
        .or_else(|| detected.filter(|index| (1..=max).contains(index)))
        .unwrap_or(max);

    let mut deployments = Vec::with_capacity(paths.len());
    for (row_index, path) in paths.iter().enumerate() {
        let row_number = row_index + 2;
        if path.trim().is_empty() {
            bail!("deploy-path-error: missing path at row {row_number}");
        }
        // The `deploy-path-error:` marker lets the web UI show a localized hint
        // to add a `deployment` column instead of the raw message.
        deployments.push(
            deployment_from_path(path, chosen)
                .map_err(|error| anyhow!("deploy-path-error: {error} (row {row_number})"))?,
        );
    }

    Ok((
        deployments,
        DeploymentSource::from_path(chosen, detected, path_levels),
    ))
}

fn column_string_values(frame: &DataFrame, column_index: usize) -> Result<Vec<String>> {
    (0..frame.height())
        .map(|row_index| {
            Ok(optional_trimmed_string(frame, column_index, row_index)?.unwrap_or_default())
        })
        .collect()
}

fn normalize_path_separators(path: &str) -> String {
    path.replace('\\', "/")
}

/// The directory levels of a path that can serve as the deployment, in
/// split-index order starting at 1. The root/prefix (index 0) and the file name
/// (last component) are excluded, mirroring `deployment_from_path`.
fn get_path_levels(path: String) -> Vec<String> {
    let normalized_path = normalize_path_separators(&path);
    let levels: Vec<String> = normalized_path.split('/').map(|comp| comp.to_string()).collect();
    if levels.len() < 2 {
        return Vec::new();
    }
    levels[1..levels.len() - 1].to_vec()
}

/// Guess which path level is the deployment, top-down: skip the levels shared by
/// all paths (the common prefix), then assume the first diverging level is the
/// collection or the deployment, and that deployments outnumber collections.
/// Returns the 1-based split index, or `None` when it cannot be inferred.
fn detect_deployment_path_index<I, S>(paths: I) -> Option<i32>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut level_names: Vec<std::collections::HashSet<String>> = Vec::new();
    let mut depth = None;
    for path in paths {
        let normalized = normalize_path_separators(path.as_ref());
        let components: Vec<&str> = normalized.split('/').collect();
        // Same exclusions as get_path_levels: root/prefix and file name.
        if components.len() < 3 {
            return None;
        }
        match depth {
            None => {
                depth = Some(components.len());
                level_names = vec![std::collections::HashSet::new(); components.len() - 2];
            }
            // Mixed depths make a single global index ill-defined; let the user decide.
            Some(depth) if depth != components.len() => return None,
            Some(_) => {}
        }
        for (level, name) in components[1..components.len() - 1].iter().enumerate() {
            if !level_names[level].contains(*name) {
                level_names[level].insert((*name).to_string());
            }
        }
    }
    // All levels shared by every path (e.g. a single deployment): nothing to infer.
    let diverge_level = level_names.iter().position(|names| names.len() > 1)?;
    let deploy_level = if diverge_level + 1 < level_names.len()
        && level_names[diverge_level + 1].len() > level_names[diverge_level].len()
    {
        diverge_level + 1
    } else {
        diverge_level
    };
    // +1 converts back to the split index (level_names[0] is split component 1).
    (deploy_level + 1).try_into().ok()
}

fn deployment_from_path(path: &str, deploy_path_index: i32) -> Result<String> {
    let index: usize = deploy_path_index
        .try_into()
        .with_context(|| format!("invalid deployment path level {deploy_path_index}"))?;
    let normalized = normalize_path_separators(path);
    let components: Vec<&str> = normalized.split('/').collect();
    // The level must be a real directory: not the root (index 0) and not the
    // file name (the last component). Otherwise we would silently pass the file
    // name off as a deployment, so refuse and let the caller surface an error.
    if index == 0 || index + 1 >= components.len() || components[index].is_empty() {
        bail!("path '{path}' has no directory level {deploy_path_index}");
    }
    Ok(components[index].to_string())
}

/// Trim header names and drop a UTF-8 BOM, which Excel writes in front of the
/// first one. A name is left alone if its cleaned form is already taken.
fn normalize_frame_headers(mut frame: DataFrame) -> Result<DataFrame> {
    let raw_headers = frame
        .get_column_names_owned()
        .into_iter()
        .map(|name| name.to_string())
        .collect::<Vec<_>>();
    for raw in raw_headers {
        let normalized = normalize_header_name(&raw);
        if raw != normalized && frame.get_column_index(&normalized).is_none() {
            frame
                .rename(&raw, normalized.as_str().into())
                .with_context(|| format!("failed to normalize CSV header '{raw}'"))?;
        }
    }

    Ok(frame)
}

fn normalize_header_name(header: &str) -> String {
    header.trim().trim_start_matches('\u{feff}').to_string()
}

fn required_trimmed_string(
    frame: &DataFrame,
    column_index: usize,
    row_index: usize,
    column_name: &str,
    row_number: usize,
) -> Result<String> {
    optional_trimmed_string(frame, column_index, row_index)?
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow!("missing {column_name} at row {row_number}"))
}

fn optional_trimmed_string(
    frame: &DataFrame,
    column_index: usize,
    row_index: usize,
) -> Result<Option<String>> {
    let value = frame
        .get_columns()
        .get(column_index)
        .ok_or_else(|| anyhow!("column index {column_index} is out of bounds"))?
        .get(row_index)
        .with_context(|| format!("failed to read row {}", row_index + 2))?;

    match value {
        AnyValue::Null => Ok(None),
        other => Ok(Some(other.str_value().trim().to_string())),
    }
}

fn parse_effective_timestamp(
    frame: &DataFrame,
    indices: &ColumnIndices,
    row_index: usize,
    row_number: usize,
) -> Result<NaiveDateTime> {
    if let Some(update_index) = indices.xmp_update_datetime {
        if let Some(raw_update) = optional_trimmed_string(frame, update_index, row_index)?
            .filter(|value| !value.is_empty())
        {
            return parse_datetime_text(&raw_update, row_number, "xmp_update_datetime");
        }
    }

    let raw_datetime =
        required_trimmed_string(frame, indices.datetime, row_index, "datetime", row_number)?;
    parse_datetime_text(&raw_datetime, row_number, "datetime")
}

fn parse_datetime_text(raw: &str, row_number: usize, column_name: &str) -> Result<NaiveDateTime> {
    let value = raw.trim();
    if value.is_empty() {
        bail!("missing {column_name} at row {row_number}");
    }

    // Camera time is local: an offset, when present, is ignored rather than
    // applied, as Serval does. Converting to UTC would move a 10:46+08:00
    // capture to 02:46 and into the wrong hour of the hour-of-day heatmap.
    if let Ok(parsed) = DateTime::parse_from_rfc3339(value) {
        return Ok(parsed.naive_local());
    }

    for format in [
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y/%m/%d %H:%M:%S%.f",
        "%Y/%m/%dT%H:%M:%S%.f",
        "%Y:%m:%d %H:%M:%S%.f",
    ] {
        if let Ok(parsed) = NaiveDateTime::parse_from_str(value, format) {
            return Ok(parsed);
        }
    }

    for format in [
        "%Y-%m-%d %H:%M:%S%.f%:z",
        "%Y-%m-%dT%H:%M:%S%.f%:z",
        "%Y/%m/%d %H:%M:%S%.f%:z",
        "%Y/%m/%dT%H:%M:%S%.f%:z",
    ] {
        if let Ok(parsed) = DateTime::parse_from_str(value, format) {
            return Ok(parsed.naive_local());
        }
    }

    // Minute precision (no seconds) — e.g. Excel exports "2026/1/14 9:38".
    // chrono parses non-zero-padded month/day/hour, so this covers "1/14 9:38" too.
    for format in [
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M",
        "%Y/%m/%d %H:%M",
        "%Y/%m/%dT%H:%M",
        "%Y:%m:%d %H:%M",
    ] {
        if let Ok(parsed) = NaiveDateTime::parse_from_str(value, format) {
            return Ok(parsed);
        }
    }

    for format in ["%Y-%m-%d", "%Y/%m/%d", "%Y:%m:%d"] {
        if let Ok(parsed) = NaiveDate::parse_from_str(value, format) {
            return parsed
                .and_hms_opt(0, 0, 0)
                .ok_or_else(|| anyhow!("datetime is out of range at row {row_number}"));
        }
    }

    bail!("failed to parse {column_name} value '{value}' at row {row_number}")
}

fn compare_deployment_names(left: &str, right: &str) -> Ordering {
    let mut left_index = 0;
    let mut right_index = 0;
    let left_bytes = left.as_bytes();
    let right_bytes = right.as_bytes();

    while left_index < left.len() && right_index < right.len() {
        let left_digit = left_bytes[left_index].is_ascii_digit();
        let right_digit = right_bytes[right_index].is_ascii_digit();

        if left_digit && right_digit {
            let left_end = advance_ascii_digits(left_bytes, left_index);
            let right_end = advance_ascii_digits(right_bytes, right_index);
            let ordering =
                compare_numeric_chunks(&left[left_index..left_end], &right[right_index..right_end]);
            if ordering != Ordering::Equal {
                return ordering;
            }
            left_index = left_end;
            right_index = right_end;
            continue;
        }

        let left_char = left[left_index..]
            .chars()
            .next()
            .expect("left_index checked against len");
        let right_char = right[right_index..]
            .chars()
            .next()
            .expect("right_index checked against len");

        let ordering = left_char
            .to_ascii_lowercase()
            .cmp(&right_char.to_ascii_lowercase());
        if ordering != Ordering::Equal {
            return ordering;
        }

        left_index += left_char.len_utf8();
        right_index += right_char.len_utf8();
    }

    left.len().cmp(&right.len())
}

fn advance_ascii_digits(bytes: &[u8], start: usize) -> usize {
    let mut end = start;
    while end < bytes.len() && bytes[end].is_ascii_digit() {
        end += 1;
    }
    end
}

fn compare_numeric_chunks(left: &str, right: &str) -> Ordering {
    let left_trimmed = left.trim_start_matches('0');
    let right_trimmed = right.trim_start_matches('0');
    let left_normalized = if left_trimmed.is_empty() {
        "0"
    } else {
        left_trimmed
    };
    let right_normalized = if right_trimmed.is_empty() {
        "0"
    } else {
        right_trimmed
    };

    left_normalized
        .len()
        .cmp(&right_normalized.len())
        .then_with(|| left_normalized.cmp(right_normalized))
        .then_with(|| left.len().cmp(&right.len()))
}

#[derive(Clone, Debug)]
struct DeploymentAccumulator {
    event_count: usize,
    first_seen: NaiveDateTime,
    last_seen: NaiveDateTime,
    media_counts: BTreeMap<String, usize>,
    has_gps: bool,
}

impl DeploymentAccumulator {
    fn new(timestamp: NaiveDateTime) -> Self {
        Self {
            event_count: 0,
            first_seen: timestamp,
            last_seen: timestamp,
            media_counts: BTreeMap::new(),
            has_gps: false,
        }
    }

    fn record(&mut self, timestamp: NaiveDateTime, media_type: &str, has_gps: bool) {
        self.event_count += 1;
        self.first_seen = self.first_seen.min(timestamp);
        self.last_seen = self.last_seen.max(timestamp);
        *self.media_counts.entry(media_type.to_string()).or_insert(0) += 1;
        self.has_gps |= has_gps;
    }
}

fn build_events_table(rows: &[EventRow], order_map: &HashMap<String, usize>) -> Result<DataFrame> {
    let mut deployments = Vec::with_capacity(rows.len());
    let mut deployment_order = Vec::with_capacity(rows.len());
    let mut timestamps = Vec::with_capacity(rows.len());
    let mut day_labels = Vec::with_capacity(rows.len());
    let mut hours = Vec::with_capacity(rows.len());
    let mut minutes = Vec::with_capacity(rows.len());
    let mut event_index = Vec::with_capacity(rows.len());
    let mut paths = Vec::with_capacity(rows.len());
    let mut media_types = Vec::with_capacity(rows.len());
    let mut media_families = Vec::with_capacity(rows.len());

    let mut current_deployment = None::<&str>;
    let mut index_within = 0_i32;

    for row in rows {
        if current_deployment != Some(row.deployment.as_str()) {
            current_deployment = Some(row.deployment.as_str());
            index_within = 0;
        }

        deployments.push(row.deployment.clone());
        deployment_order.push(order_map[&row.deployment] as i32);
        timestamps.push(timestamp_to_ns(row.timestamp)?);
        day_labels.push(day_label(row.timestamp));
        hours.push(hour_of_day(row.timestamp));
        minutes.push(minute_of_day(row.timestamp));
        event_index.push(index_within);
        paths.push(row.path.clone());
        media_types.push(row.media_type.clone());
        media_families.push(row.media_family.clone());
        index_within += 1;
    }

    build_event_dataframe(
        deployments,
        deployment_order,
        timestamps,
        day_labels,
        hours,
        minutes,
        event_index,
        paths,
        media_types,
        media_families,
    )
}

fn build_detail_tables(
    rows: &[EventRow],
    deployments: &[DeploymentSummary],
) -> Result<BTreeMap<String, DataFrame>> {
    let mut grouped = BTreeMap::<String, Vec<&EventRow>>::new();
    for row in rows {
        grouped.entry(row.deployment.clone()).or_default().push(row);
    }

    let mut tables = BTreeMap::new();
    for deployment in deployments {
        let group = grouped.get(&deployment.deployment).ok_or_else(|| {
            anyhow!(
                "missing event rows for deployment {}",
                deployment.deployment
            )
        })?;

        let mut deployments_col = Vec::with_capacity(group.len());
        let mut deployment_order = Vec::with_capacity(group.len());
        let mut timestamps = Vec::with_capacity(group.len());
        let mut day_labels = Vec::with_capacity(group.len());
        let mut hours = Vec::with_capacity(group.len());
        let mut minutes = Vec::with_capacity(group.len());
        let mut event_index = Vec::with_capacity(group.len());
        let mut paths = Vec::with_capacity(group.len());
        let mut media_types = Vec::with_capacity(group.len());
        let mut media_families = Vec::with_capacity(group.len());

        for (index, row) in group.iter().enumerate() {
            deployments_col.push(row.deployment.clone());
            deployment_order.push(deployment.order as i32);
            timestamps.push(timestamp_to_ns(row.timestamp)?);
            day_labels.push(day_label(row.timestamp));
            hours.push(hour_of_day(row.timestamp));
            minutes.push(minute_of_day(row.timestamp));
            event_index.push(index as i32);
            paths.push(row.path.clone());
            media_types.push(row.media_type.clone());
            media_families.push(row.media_family.clone());
        }

        tables.insert(
            deployment.deployment.clone(),
            build_event_dataframe(
                deployments_col,
                deployment_order,
                timestamps,
                day_labels,
                hours,
                minutes,
                event_index,
                paths,
                media_types,
                media_families,
            )?,
        );
    }

    Ok(tables)
}

fn build_event_dataframe(
    deployments: Vec<String>,
    deployment_order: Vec<i32>,
    timestamps: Vec<i64>,
    day_labels: Vec<String>,
    hours: Vec<f64>,
    minutes: Vec<f64>,
    event_index: Vec<i32>,
    paths: Vec<String>,
    media_types: Vec<String>,
    media_families: Vec<String>,
) -> Result<DataFrame> {
    DataFrame::new(vec![
        Series::new("deployment".into(), deployments).into(),
        Series::new("deployment_order".into(), deployment_order).into(),
        Series::new("timestamp".into(), timestamps).into(),
        Series::new("day_label".into(), day_labels).into(),
        Series::new("hour_of_day".into(), hours).into(),
        Series::new("minute_of_day".into(), minutes).into(),
        Series::new("event_index".into(), event_index).into(),
        Series::new("path".into(), paths).into(),
        Series::new("media_type".into(), media_types).into(),
        Series::new("media_family".into(), media_families).into(),
    ])
    .context("failed to build events dataframe")
}

fn build_overview_table(
    bucket: OverviewBucket,
    rows: &[EventRow],
    deployments: &[DeploymentSummary],
    order_map: &HashMap<String, usize>,
    min_timestamp: NaiveDateTime,
    max_timestamp: NaiveDateTime,
) -> Result<DataFrame> {
    let bucket_starts = enumerate_buckets(bucket, min_timestamp, max_timestamp);
    let mut counts = HashMap::<(usize, i64), i64>::new();

    for row in rows {
        let deployment_order = order_map[&row.deployment];
        let bucket_start = bucket_floor(bucket, row.timestamp);
        let bucket_ns = timestamp_to_ns(bucket_start)?;
        *counts.entry((deployment_order, bucket_ns)).or_insert(0) += 1;
    }

    let total_cells = deployments.len() * bucket_starts.len();
    let mut deployment_col = Vec::with_capacity(total_cells);
    let mut order_col = Vec::with_capacity(total_cells);
    let mut bucket_ns_col = Vec::with_capacity(total_cells);
    let mut bucket_label_col = Vec::with_capacity(total_cells);
    let mut count_col = Vec::with_capacity(total_cells);

    for deployment in deployments.iter().rev() {
        for bucket_start in &bucket_starts {
            let bucket_ns = timestamp_to_ns(*bucket_start)?;
            deployment_col.push(deployment.deployment.clone());
            order_col.push(deployment.order as i32);
            bucket_ns_col.push(bucket_ns);
            bucket_label_col.push(format_bucket_label(bucket, *bucket_start));
            count_col.push(*counts.get(&(deployment.order, bucket_ns)).unwrap_or(&0));
        }
    }

    DataFrame::new(vec![
        Series::new("deployment".into(), deployment_col).into(),
        Series::new("deployment_order".into(), order_col).into(),
        Series::new("bucket_start".into(), bucket_ns_col).into(),
        Series::new("bucket_label".into(), bucket_label_col).into(),
        Series::new("event_count".into(), count_col).into(),
    ])
    .context("failed to build overview dataframe")
}

fn build_hour_heatmap(
    rows: &[EventRow],
    deployments: &[DeploymentSummary],
    order_map: &HashMap<String, usize>,
) -> Result<DataFrame> {
    let mut counts = HashMap::<(usize, u32), i64>::new();
    for row in rows {
        let deployment_order = order_map[&row.deployment];
        *counts
            .entry((deployment_order, row.timestamp.hour()))
            .or_insert(0) += 1;
    }

    let total_cells = deployments.len() * 24;
    let mut deployment_col = Vec::with_capacity(total_cells);
    let mut order_col = Vec::with_capacity(total_cells);
    let mut hour_value_col = Vec::with_capacity(total_cells);
    let mut hour_label_col = Vec::with_capacity(total_cells);
    let mut count_col = Vec::with_capacity(total_cells);

    for deployment in deployments.iter().rev() {
        for hour in 0..24_u32 {
            deployment_col.push(deployment.deployment.clone());
            order_col.push(deployment.order as i32);
            hour_value_col.push(hour as i32);
            hour_label_col.push(format!("{hour:02}:00"));
            count_col.push(*counts.get(&(deployment.order, hour)).unwrap_or(&0));
        }
    }

    DataFrame::new(vec![
        Series::new("deployment".into(), deployment_col).into(),
        Series::new("deployment_order".into(), order_col).into(),
        Series::new("hour".into(), hour_value_col).into(),
        Series::new("hour_label".into(), hour_label_col).into(),
        Series::new("event_count".into(), count_col).into(),
    ])
    .context("failed to build hour heatmap dataframe")
}

fn infer_media_type_from_path(path: &str) -> String {
    let lowered = path.to_ascii_lowercase();
    let trimmed = lowered.strip_suffix(".xmp").unwrap_or(&lowered);
    let extension = trimmed
        .rsplit_once('.')
        .map(|(_, ext)| ext)
        .unwrap_or("unknown");

    // Same mapping as Serval's `schema.rs`.
    match extension {
        "jpg" | "jpeg" => "image/jpeg".to_string(),
        "png" => "image/png".to_string(),
        "mp4" => "video/mp4".to_string(),
        "mov" => "video/quicktime".to_string(),
        "avi" => "video/x-msvideo".to_string(),
        other => other.to_string(),
    }
}

fn normalize_media_type(value: &str) -> String {
    value.trim().to_ascii_lowercase()
}

fn media_family(media_type: &str, path: &str) -> &'static str {
    if media_type.starts_with("image/") {
        "image"
    } else if media_type.starts_with("video/") {
        "video"
    } else {
        match infer_media_type_from_path(path).as_str() {
            value if value.starts_with("video/") => "video",
            _ => "image",
        }
    }
}

fn bucket_floor(bucket: OverviewBucket, timestamp: NaiveDateTime) -> NaiveDateTime {
    let date = timestamp.date();

    match bucket {
        OverviewBucket::Day => date.and_hms_opt(0, 0, 0).expect("valid midnight"),
        OverviewBucket::Week => {
            let days_from_monday = date.weekday().num_days_from_monday() as i64;
            (date - Duration::days(days_from_monday))
                .and_hms_opt(0, 0, 0)
                .expect("valid monday midnight")
        }
        OverviewBucket::Month => NaiveDate::from_ymd_opt(date.year(), date.month(), 1)
            .expect("valid first day of month")
            .and_hms_opt(0, 0, 0)
            .expect("valid month midnight"),
    }
}

fn enumerate_buckets(
    bucket: OverviewBucket,
    min_timestamp: NaiveDateTime,
    max_timestamp: NaiveDateTime,
) -> Vec<NaiveDateTime> {
    let mut current = bucket_floor(bucket, min_timestamp);
    let end = bucket_floor(bucket, max_timestamp);
    let mut buckets = Vec::new();

    while current <= end {
        buckets.push(current);
        current = next_bucket(bucket, current);
    }

    buckets
}

fn next_bucket(bucket: OverviewBucket, current: NaiveDateTime) -> NaiveDateTime {
    match bucket {
        OverviewBucket::Day => current + Duration::days(1),
        OverviewBucket::Week => current + Duration::weeks(1),
        OverviewBucket::Month => {
            let year = current.date().year();
            let month = current.date().month();
            let (next_year, next_month) = if month == 12 {
                (year + 1, 1)
            } else {
                (year, month + 1)
            };

            NaiveDate::from_ymd_opt(next_year, next_month, 1)
                .expect("valid first day for next month")
                .and_hms_opt(0, 0, 0)
                .expect("valid next month midnight")
        }
    }
}

fn format_bucket_label(bucket: OverviewBucket, value: NaiveDateTime) -> String {
    match bucket {
        OverviewBucket::Day | OverviewBucket::Week => value.format("%Y-%m-%d").to_string(),
        OverviewBucket::Month => value.format("%Y-%m").to_string(),
    }
}

fn timestamp_to_ns(timestamp: NaiveDateTime) -> Result<i64> {
    timestamp
        .and_utc()
        .timestamp_nanos_opt()
        .ok_or_else(|| anyhow!("timestamp is out of nanosecond range: {timestamp}"))
}

fn hour_of_day(timestamp: NaiveDateTime) -> f64 {
    timestamp.hour() as f64 + timestamp.minute() as f64 / 60.0 + timestamp.second() as f64 / 3600.0
}

fn minute_of_day(timestamp: NaiveDateTime) -> f64 {
    timestamp.hour() as f64 * 60.0 + timestamp.minute() as f64 + timestamp.second() as f64 / 60.0
}

fn day_label(timestamp: NaiveDateTime) -> String {
    timestamp.format("%Y-%m-%d").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn summary<'a>(data: &'a PreparedData, name: &str) -> &'a DeploymentSummary {
        data.deployments
            .iter()
            .find(|deployment| deployment.deployment == name)
            .expect("deployment present")
    }

    #[test]
    fn gps_requires_both_coordinates_nonzero() {
        let csv = "path,deployment,datetime,latitude,longitude\n\
            a.jpg,withgps,2025-03-01 06:00:00,31.2,121.4\n\
            b.jpg,zeros,2025-03-01 06:00:00,0,0\n\
            c.jpg,partial,2025-03-01 06:00:00,31.2,0\n\
            d.jpg,empty,2025-03-01 06:00:00,,\n";
        let data = PreparedData::from_csv_text(csv, None).expect("parse csv");
        assert!(summary(&data, "withgps").has_gps);
        assert!(!summary(&data, "zeros").has_gps);
        assert!(!summary(&data, "partial").has_gps);
        assert!(!summary(&data, "empty").has_gps);
    }

    #[test]
    fn gps_marked_when_any_row_has_coordinates() {
        let csv = "path,deployment,datetime,latitude,longitude\n\
            a.jpg,mix,2025-03-01 06:00:00,,\n\
            b.jpg,mix,2025-03-02 06:00:00,31.2,121.4\n";
        let data = PreparedData::from_csv_text(csv, None).expect("parse csv");
        assert!(summary(&data, "mix").has_gps);
    }

    #[test]
    fn no_gps_columns_means_no_gps() {
        let csv = "path,deployment,datetime\n\
            a.jpg,nogps,2025-03-01 06:00:00\n";
        let data = PreparedData::from_csv_text(csv, None).expect("parse csv");
        assert!(!summary(&data, "nogps").has_gps);
    }

    #[test]
    fn single_coordinate_column_is_optional_and_not_gps() {
        // Only one of the two coordinate columns present: still parses, and a
        // single coordinate never counts as GPS.
        let csv = "path,deployment,datetime,latitude\n\
            a.jpg,latonly,2025-03-01 06:00:00,31.2\n";
        let data = PreparedData::from_csv_text(csv, None).expect("parse csv");
        assert!(!summary(&data, "latonly").has_gps);
    }

    #[test]
    fn get_path_levels_excludes_root_and_file() {
        assert_eq!(
            get_path_levels("project/col_a/dep1/IMG_0001.jpg".to_string()),
            vec!["col_a".to_string(), "dep1".to_string()]
        );
        assert_eq!(
            get_path_levels(r"project\col_a\dep1\IMG.jpg".to_string()),
            vec!["col_a".to_string(), "dep1".to_string()]
        );
        assert!(get_path_levels("IMG_0001.jpg".to_string()).is_empty());
    }

    #[test]
    fn detect_and_extract_match_serval_semantics() {
        // Collection diverges first; deployments outnumber collections -> level 2.
        let paths = [
            "project/col_a/dep1/IMG_0001.jpg",
            "project/col_a/dep2/IMG_0001.jpg",
            "project/col_b/dep3/IMG_0002.jpg",
        ];
        assert_eq!(detect_deployment_path_index(paths), Some(2));
        assert_eq!(
            deployment_from_path("project/col_a/dep1/IMG_0001.jpg", 2).unwrap(),
            "dep1"
        );
        // Single deployment: nothing to infer.
        assert_eq!(
            detect_deployment_path_index(["p/c/dep1/a.jpg", "p/c/dep1/b.jpg"]),
            None
        );
        // Mixed depth: ill-defined.
        assert_eq!(
            detect_deployment_path_index(["p/c/dep1/a.jpg", "p/c/dep2/100MEDIA/b.jpg"]),
            None
        );
    }

    #[test]
    fn deployment_from_path_rejects_root_and_file_name() {
        assert_eq!(deployment_from_path("a/b/file.jpg", 1).unwrap(), "b");
        // Index 2 lands on the file name, not a directory -> error, not "file.jpg".
        assert!(deployment_from_path("a/b/file.jpg", 2).is_err());
        // Root and out-of-range are rejected.
        assert!(deployment_from_path("a/b/file.jpg", 0).is_err());
        assert!(deployment_from_path("a/b/file.jpg", 9).is_err());
    }

    #[test]
    fn mixed_depth_paths_error_instead_of_silent_drop() {
        // The shorter path has no directory at the chosen level: refuse the whole
        // parse (no graphs) rather than deriving a bogus/filename deployment.
        let csv = "path,datetime\n\
            a/b/c/IMG_0001.jpg,2025-03-01 06:00:00\n\
            a/b/IMG_0002.jpg,2025-03-02 06:00:00\n";
        let error = PreparedData::from_csv_text(csv, None)
            .map(|_| ())
            .expect_err("mixed-depth paths must error")
            .to_string();
        assert!(error.contains("deploy-path-error"), "got: {error}");
    }

    #[test]
    fn derives_deployment_from_path_when_column_absent() {
        // No deployment column; two deployments under one collection -> level 2.
        let csv = "path,datetime\n\
            project/col_a/dep1/IMG_0001.jpg,2025-03-01 06:00:00\n\
            project/col_a/dep1/IMG_0002.jpg,2025-03-02 06:00:00\n\
            project/col_a/dep2/IMG_0003.jpg,2025-03-03 06:00:00\n";
        let data = PreparedData::from_csv_text(csv, None).expect("parse csv");
        assert!(data.deployment_source.from_path);
        assert_eq!(data.deployment_source.detected_path_index, Some(2));
        assert_eq!(data.deployment_source.path_index, Some(2));
        let mut names: Vec<_> = data.deployments.iter().map(|d| d.deployment.clone()).collect();
        names.sort();
        assert_eq!(names, vec!["dep1".to_string(), "dep2".to_string()]);
    }

    #[test]
    fn path_index_override_selects_a_different_level() {
        let csv = "path,datetime\n\
            project/col_a/dep1/IMG_0001.jpg,2025-03-01 06:00:00\n\
            project/col_a/dep2/IMG_0002.jpg,2025-03-02 06:00:00\n";
        // Level 1 is the collection instead of the deployment.
        let data = PreparedData::from_csv_text(csv, Some(1)).expect("parse csv");
        assert_eq!(data.deployment_source.path_index, Some(1));
        assert_eq!(
            data.deployments.iter().map(|d| d.deployment.clone()).collect::<Vec<_>>(),
            vec!["col_a".to_string()]
        );
    }

    #[test]
    fn deployment_column_takes_precedence_over_path() {
        let csv = "path,deployment,datetime\n\
            project/col_a/dep1/IMG_0001.jpg,explicit,2025-03-01 06:00:00\n";
        let data = PreparedData::from_csv_text(csv, None).expect("parse csv");
        assert!(!data.deployment_source.from_path);
        assert_eq!(data.default_deployment(), "explicit");
    }

    #[test]
    fn offset_is_ignored_not_applied() {
        // Camera time is local (Serval's rule): the written clock time stands.
        let expected = NaiveDate::from_ymd_opt(2024, 5, 15)
            .unwrap()
            .and_hms_opt(10, 46, 46)
            .unwrap();
        for raw in [
            "2024-05-15T10:46:46+08:00",
            "2024-05-15T10:46:46Z",
            "2024-05-15 10:46:46+08:00",
            "2024/05/15 10:46:46-05:00",
            "2024-05-15 10:46:46",
        ] {
            assert_eq!(parse_datetime_text(raw, 2, "datetime").unwrap(), expected, "{raw}");
        }

        let csv = "path,deployment,datetime\n\
            a.jpg,dep,2024-05-15T10:46:46+08:00\n";
        let data = PreparedData::from_csv_text(csv, None).expect("parse csv");
        assert_eq!(data.min_timestamp, expected);
    }

    #[test]
    fn every_column_is_read_as_text() {
        // Leading zeros survive, and a column that looks numeric for the first
        // rows does not fail the read when text turns up later.
        let mut csv = String::from("path,deployment,datetime,custom\n");
        for row in 0..1_200 {
            csv.push_str(&format!("a{row}.jpg,007,2025-03-01 06:00:00,{row}\n"));
        }
        csv.push_str("z.jpg,007,2025-03-01 06:00:00,not a number\n");
        let data = PreparedData::from_csv_text(&csv, None).expect("parse csv");
        assert_eq!(data.default_deployment(), "007");
    }

    #[test]
    fn headers_come_from_the_csv_reader() {
        // A BOM, surrounding spaces and a quoted name with a comma in it.
        let csv = "\u{feff}path,\"note, free text\", deployment ,datetime\n\
            a.jpg,\"x, y\",dep1,2025-03-01 06:00:00\n";
        let data = PreparedData::from_csv_text(csv, None).expect("parse csv");
        assert!(!data.deployment_source.from_path);
        assert_eq!(data.default_deployment(), "dep1");
    }

    #[test]
    fn media_type_from_path_ignores_case_and_knows_avi() {
        assert_eq!(infer_media_type_from_path("d/IMG_0001.JPG.XMP"), "image/jpeg");
        assert_eq!(infer_media_type_from_path("d/IMG_0001.jpg.xmp"), "image/jpeg");
        assert_eq!(infer_media_type_from_path("d/CLIP.AVI"), "video/x-msvideo");
        assert_eq!(infer_media_type_from_path("d/clip.mov.Xmp"), "video/quicktime");
        assert_eq!(media_family("", "d/CLIP.AVI.XMP"), "video");
    }
}

