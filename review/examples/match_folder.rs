//! How a folder upload would match a table, without a browser:
//!   cargo run --release --example match_folder -- tags.csv /path/to/picked/folder
//! Lists the folder as `<input webkitdirectory>` reports it (paths relative to
//! the folder's parent, starting with its own name) and prints the counts and
//! a few ambiguous examples.
use caracal_review::media_path::{PathMatch, match_paths};
use caracal_review::records::Records;
use caracal_review::table::Table;
use std::path::Path;

fn walk(dir: &Path, prefix: &str, out: &mut Vec<String>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let rel = format!("{prefix}/{name}");
        if entry.file_type().unwrap().is_dir() {
            walk(&entry.path(), &rel, out);
        } else {
            out.push(rel);
        }
    }
}

fn main() {
    let mut args = std::env::args().skip(1);
    let (table, folder) = (args.next().unwrap(), args.next().unwrap());
    let records = Records::from_table(Table::parse(&std::fs::read(&table).unwrap()).unwrap(), None).unwrap();
    let root = Path::new(&folder);
    let mut picked = Vec::new();
    walk(root, &root.file_name().unwrap().to_string_lossy(), &mut picked);
    let paths: Vec<&str> = records.all.iter().map(|r| r.media.as_str()).collect();
    let t = std::time::Instant::now();
    let matches = match_paths(&paths, &picked);
    let (mut matched, mut unmatched, mut ambiguous, mut copies) = (0, 0, Vec::new(), 0);
    for (i, m) in matches.iter().enumerate() {
        match m {
            PathMatch::Matched { picked: p } => {
                matched += 1;
                // The file chosen sits where the table says, below the folder.
                let below = picked[*p].split_once('/').map_or("", |(_, rest)| rest);
                assert!(paths[i].replace('\\', "/").ends_with(&format!("/{below}")), "{} -> {}", paths[i], picked[*p]);
                if paths[i].contains("/serval_output/") {
                    copies += 1;
                }
            }
            PathMatch::Unmatched => unmatched += 1,
            PathMatch::Ambiguous => ambiguous.push(paths[i]),
        }
    }
    println!(
        "{} files, {} picked: {matched} matched, {unmatched} unmatched, {} ambiguous ({:?})",
        paths.len(), picked.len(), ambiguous.len(), t.elapsed()
    );
    println!("  {copies} of the table's files are inside a serval_output folder");
    for path in ambiguous.iter().take(3) {
        println!("  ambiguous: {path}");
    }
}
