//! Row-level time and read-status rules for Serval tables.
use anyhow::{Result, anyhow, bail};
use chrono::{DateTime, NaiveDate, NaiveDateTime};

/// (CSV row number, path, issue kind, read error or malformed timestamp).
pub type Issue = (usize, String, &'static str, String);

#[derive(Default, serde::Serialize)]
pub struct IssueCounts {
    pub failed: usize,
    pub missing: usize,
    pub malformed: usize,
}

#[derive(Default)]
pub struct Issues {
    pub counts: IssueCounts,
    // Only the first page is displayed. Keep counting after the preview fills.
    preview: Vec<Issue>,
}

impl Issues {
    pub fn record(&mut self, row: usize, path: &str, kind: &'static str, reason: &str) {
        match kind {
            "missing" => self.counts.missing += 1,
            "malformed" => self.counts.malformed += 1,
            _ => self.counts.failed += 1,
        }
        if self.preview.len() < 200 {
            self.preview.push((row, path.to_owned(), kind, reason.to_owned()));
        }
    }

    pub fn preview(&self) -> &[Issue] {
        &self.preview
    }
}

pub struct TimeColumns {
    datetime: Option<usize>,
    update: Option<usize>,
    read_status: Option<usize>,
    read_error: Option<usize>,
    xmp_status: Option<usize>,
}

impl TimeColumns {
    pub fn find(column: impl Fn(&str) -> Option<usize>) -> Self {
        Self {
            datetime: column("datetime"),
            update: column("xmp_update_datetime"),
            read_status: column("read_status"),
            read_error: column("read_error"),
            xmp_status: column("xmp_status"),
        }
    }

    pub fn has_time(&self) -> bool {
        self.datetime.is_some() || self.update.is_some()
    }

    pub fn read<'a>(&self, cell: impl Fn(usize) -> &'a str) -> Result<NaiveDateTime, (&'static str, &'a str)> {
        let value = |column: Option<usize>| column.map(&cell).unwrap_or("").trim();
        if value(self.read_status).eq_ignore_ascii_case("failed") {
            return Err(("read_failed", value(self.read_error)));
        }
        if value(self.xmp_status).eq_ignore_ascii_case("failed") {
            return Err(("init_failed", ""));
        }
        let update = value(self.update);
        let raw = if update.is_empty() { value(self.datetime) } else { update };
        if raw.is_empty() {
            return Err(("missing", ""));
        }
        parse_datetime_text(raw, 0, "datetime").ok()
            .filter(|time| time.and_utc().timestamp_nanos_opt().is_some())
            .ok_or(("malformed", raw))
    }
}

pub(crate) fn parse_datetime_text(raw: &str, row_number: usize, column_name: &str) -> Result<NaiveDateTime> {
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
