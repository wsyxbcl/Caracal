// Runs Waxbill's bridge.rs unchanged (included by path) for Caracal's tests.
// `bridge.rs` is a link to Waxbill's src/bridge.rs, made by run.mjs (not committed).
mod bridge;
mod repair {
    // Stand-ins for Waxbill's repair::text and repair::column, UTF-8 only
    // (Waxbill's GBK/UTF-16 detection is its own concern).
    use std::path::Path;
    pub fn text(path: &Path) -> Result<String, String> {
        let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        Ok(text.trim_start_matches('\u{feff}').to_string())
    }
    pub fn column(path: &Path, name: &str) -> Result<Vec<String>, String> {
        let text = text(path)?; let mut reader = csv::ReaderBuilder::new().has_headers(false).flexible(true).from_reader(text.as_bytes());
        let rows: Vec<csv::StringRecord> = reader.records().collect::<Result<_, _>>().map_err(|e| e.to_string())?;
        let Some(index) = rows.first().and_then(|h| h.iter().position(|c| c.trim() == name)) else { return Ok(Vec::new()) };
        Ok(rows.iter().skip(1).filter_map(|r| r.get(index).map(str::to_string)).collect())
    }
}
fn main() {
    let bridge = bridge::Bridge::start().expect("listen");
    for table in std::env::args().skip(1) {
        println!("{table}\t{}", bridge.share(std::path::Path::new(&table)));
    }
    loop { std::thread::park(); }
}
