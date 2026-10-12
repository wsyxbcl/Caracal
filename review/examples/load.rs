//! Time the model on a real table: cargo run --release --example load -- tags.csv
use std::time::Instant;

use caracal_review::edit::Scope;
use caracal_review::records::{Filters, Order, Records};
use caracal_review::table::Table;

fn main() {
    let path = std::env::args().nth(1).expect("a tags.csv");
    let bytes = std::fs::read(&path).unwrap();
    let t = Instant::now();
    let table = match Table::parse(&bytes) {
        Ok(table) => table,
        Err(error) => return println!("{path}: {error}"),
    };
    let parsed = t.elapsed();
    let rows = table.rows.len();
    let records = match Records::from_table(table, None) {
        Ok(records) => records,
        Err(error) => return println!("{path}: {error}"),
    };
    let built = t.elapsed();
    let all = Filters::default();
    let t2 = Instant::now();
    let kept = records.query(&all, Order::Time);
    let queried = t2.elapsed();
    let counts = records.counts(&all);
    let counted = t2.elapsed() - queried;
    let top = counts.species.first().map(|(s, _)| s.clone()).unwrap_or_default();
    let one = Filters { species: vec![top.clone()], ..Default::default() };
    let t3 = Instant::now();
    let narrowed = records.query(&one, Order::Time).len();
    let _ = records.counts(&one);
    let filtered = t3.elapsed();
    let t5 = Instant::now();
    let _ = (records.values(false), records.values(true));
    let values = t5.elapsed();
    let t4 = Instant::now();
    let out = records.export(&Scope::All);
    let exported = t4.elapsed();
    println!(
        "{rows} rows -> {} files | parse {:?}, records {:?} | query {:?}, counts {:?}, '{top}' query+counts {:?} ({narrowed}) | values {:?} | export {:?} ({} B) | deployments {} {:?}",
        kept.len(), parsed, built - parsed, queried, counted, filtered, values, exported, out.len(), counts.deployments.len(), records.deployment_source.level
    );
}
