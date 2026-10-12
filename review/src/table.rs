//! A CSV table read so that it can be written back unchanged: every row keeps
//! its source text next to its parsed cells, and the header line, newline style
//! and byte-order mark are remembered.

use anyhow::{Context, Result, bail};

const BOM: &str = "\u{feff}";

pub struct Table {
    /// Column names, trimmed and without a BOM.
    pub header: Vec<String>,
    header_line: String,
    pub rows: Vec<Row>,
    newline: &'static str,
}

pub struct Row {
    pub cells: Vec<String>,
    /// The row as it appeared in the file, without its line ending.
    pub raw: String,
}

impl Table {
    pub fn parse(bytes: &[u8]) -> Result<Table> {
        let text = std::str::from_utf8(bytes).map_err(|_| {
            anyhow::anyhow!(
                "not-utf8: the table is not UTF-8 text. Tables saved by Excel on Chinese Windows are often GBK; save it again as \"CSV UTF-8\""
            )
        })?;
        let text = text.strip_prefix(BOM).unwrap_or(text);
        if text.trim().is_empty() {
            bail!("the table is empty");
        }

        let mut reader = csv::ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .from_reader(text.as_bytes());
        let mut record = csv::StringRecord::new();
        let mut spans = Vec::new();
        loop {
            let start = reader.position().byte() as usize;
            let more = reader
                .read_record(&mut record)
                .with_context(|| format!("cannot read the table near byte {start}"))?;
            if !more {
                break;
            }
            let end = reader.position().byte() as usize;
            let raw = text[start..end].trim_start_matches(['\r', '\n']).trim_end_matches(['\r', '\n']);
            spans.push((record.iter().map(str::to_string).collect::<Vec<_>>(), raw.to_string()));
        }

        let mut spans = spans.into_iter();
        let (header_cells, header_line) = spans.next().context("the table has no header")?;
        let header = header_cells
            .iter()
            .map(|name| name.trim_start_matches(BOM).trim().to_string())
            .collect();
        let newline = if text[header_line.len()..].starts_with("\r\n") { "\r\n" } else { "\n" };
        let rows = spans
            .filter(|(cells, _)| !(cells.len() == 1 && cells[0].is_empty()))
            .map(|(cells, raw)| Row { cells, raw })
            .collect();
        Ok(Table { header, header_line, rows, newline })
    }

    pub fn column(&self, name: &str) -> Option<usize> {
        self.header.iter().position(|column| column == name)
    }

    /// The trimmed cell, or "" when the column is absent or the row is short.
    pub fn cell(&self, row: usize, column: Option<usize>) -> &str {
        column
            .and_then(|c| self.rows[row].cells.get(c))
            .map_or("", |value| value.trim())
    }

    /// Write the table: the header as read plus `added` columns, then `lines`.
    /// UTF-8 with a BOM, which Excel and WPS need to read Chinese text and which
    /// Serval accepts; the newline style of the input.
    pub fn write(&self, added: &[&str], lines: impl IntoIterator<Item = String>) -> String {
        let mut out = String::from(BOM);
        out.push_str(&self.header_line);
        for name in added {
            out.push(',');
            out.push_str(&quote(name));
        }
        out.push_str(self.newline);
        for line in lines {
            out.push_str(&line);
            out.push_str(self.newline);
        }
        out
    }
}

/// A cell for a written row: quoted only when it has to be.
pub fn quote(value: &str) -> String {
    if value.contains([',', '"', '\r', '\n']) || value != value.trim() {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_keep_their_source_text() {
        let text = "\u{feff}path ,\"species\",rating\r\n\
            a.jpg,\"Snow leopard\",5\r\n\
            \r\n\
            \"b, c.jpg\",\"say \"\"hi\"\"\",\r\n";
        let table = Table::parse(text.as_bytes()).unwrap();
        assert_eq!(table.header, ["path", "species", "rating"]);
        assert_eq!(table.rows.len(), 2);
        assert_eq!(table.rows[0].raw, "a.jpg,\"Snow leopard\",5");
        assert_eq!(table.rows[1].cells, ["b, c.jpg", "say \"hi\"", ""]);
        assert_eq!(table.rows[1].raw, "\"b, c.jpg\",\"say \"\"hi\"\"\",");
        let written = table.write(&[], table.rows.iter().map(|row| row.raw.clone()));
        assert_eq!(written, text.replace("\r\n\r\n", "\r\n"));
    }

    #[test]
    fn quoted_newlines_stay_inside_a_row() {
        let text = "path,custom\na.jpg,\"two\nlines\"\nb.jpg,x\n";
        let table = Table::parse(text.as_bytes()).unwrap();
        assert_eq!(table.rows.len(), 2);
        assert_eq!(table.rows[0].raw, "a.jpg,\"two\nlines\"");
        assert_eq!(table.write(&[], table.rows.iter().map(|r| r.raw.clone())), format!("\u{feff}{text}"));
    }

    #[test]
    fn gbk_is_refused_with_a_reason() {
        // "雪豹" in GBK.
        let bytes = b"path,species\na.jpg,\xd1\xa9\xb1\xaa\n";
        let error = Table::parse(bytes).err().unwrap().to_string();
        assert!(error.starts_with("not-utf8:"), "{error}");
    }

    #[test]
    fn quoting_only_when_needed() {
        assert_eq!(quote("Snow leopard"), "Snow leopard");
        assert_eq!(quote("a,b"), "\"a,b\"");
        assert_eq!(quote("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(quote(""), "");
    }
}
