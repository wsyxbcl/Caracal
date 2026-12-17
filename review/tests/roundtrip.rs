//! The spec's acceptance test: read a Serval tags.csv, change one rating and
//! one species, export, and ask `serval xmp write --dry-run` what it would do.
//! It must change exactly those two files, in exactly those fields.
//!
//! Needs a table whose paths exist on this machine and Serval 0.8+, so it only
//! runs when asked:
//!
//!   CARACAL_ROUNDTRIP_TABLE=/path/to/tags.csv SERVAL_BIN=/path/to/serval \
//!     cargo test --test roundtrip -- --ignored --nocapture
//!
//! `--dry-run` reads the sidecars and writes nothing.

use std::process::Command;

use caracal_review::edit::{Edit, History, Scope};
use caracal_review::records::Records;
use caracal_review::table::Table;
use serde_json::Value;

fn dry_run(serval: &str, csv: &str, name: &str) -> Value {
    let path = std::env::temp_dir().join(format!("caracal-roundtrip-{}-{name}.csv", std::process::id()));
    std::fs::write(&path, csv).unwrap();
    let output = Command::new(serval)
        .args(["xmp", "write"])
        .arg(&path)
        .args(["--dry-run", "--progress", "json"])
        .output()
        .expect("run serval");
    std::fs::remove_file(&path).ok();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "serval failed:\n{stderr}");
    stderr
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|event| event["serval"] == "summary")
        .unwrap_or_else(|| panic!("no summary in:\n{stderr}"))
}

#[test]
#[ignore = "needs CARACAL_ROUNDTRIP_TABLE and SERVAL_BIN"]
fn serval_xmp_write_sees_exactly_the_edits() {
    let table_path = std::env::var("CARACAL_ROUNDTRIP_TABLE").expect("CARACAL_ROUNDTRIP_TABLE");
    let serval = std::env::var("SERVAL_BIN").unwrap_or_else(|_| "serval".into());
    let bytes = std::fs::read(&table_path).unwrap();
    let mut records = Records::from_table(Table::parse(&bytes).unwrap(), None).unwrap();
    let files = records.all.len();

    // Untouched, the export is the table itself.
    let untouched = records.export(&Scope::All);
    let original = String::from_utf8(bytes.clone()).unwrap();
    assert_eq!(untouched.trim_start_matches('\u{feff}'), original.trim_start_matches('\u{feff}'));

    // One rating on a file that has a species; one species renamed on another.
    let labelled: Vec<usize> =
        (0..files).filter(|&i| records.all[i].current.species().len() == 1).collect();
    let (rated, renamed) = (labelled[0], labelled[1]);
    let new_rating = if records.all[rated].current.rating == Some(4) { 2 } else { 4 };
    let old_species = records.all[renamed].current.species()[0].to_string();
    let mut history = History::default();
    records
        .apply(&mut history, Edit::Rating { files: vec![records.all[rated].media.clone()], rating: new_rating })
        .unwrap();
    records
        .apply(
            &mut history,
            Edit::RenameSpecies {
                files: vec![records.all[renamed].media.clone()],
                from: old_species.clone(),
                to: format!("{old_species} (roundtrip)"),
            },
        )
        .unwrap();
    println!(
        "rated {} -> {new_rating}; renamed {} on {}",
        records.all[rated].media, old_species, records.all[renamed].media
    );

    records.apply(&mut history, Edit::Description {
        files: vec![records.all[rated].media.clone()],
        text: "CSV only, 复核".into(),
    }).unwrap();
    let observation = &records.original_observations(&records.all[rated])[0];
    for (field, value) in [("behavior", "walking|marking"), ("sex", "female|male"), ("life_stage", "adult|juvenile")] {
        records.apply(&mut history, Edit::Attribute {
            files: vec![records.all[rated].media.clone()],
            index: 0, source: observation.source, pair: observation.pair.clone(),
            field: field.into(), value: value.into(),
        }).unwrap();
    }
    for (scope, name) in [
        (Scope::Changed, "changed"),
        (Scope::All, "all"),
        (Scope::Writeback(vec![rated, renamed]), "writeback"),
    ] {
        let summary = dry_run(&serval, &records.export(&scope), name);
        println!("{name}: {summary}");
        assert_eq!(summary["changed"], 2, "{name}");
        assert_eq!(summary["failed"], 0, "{name}");
        assert_eq!(summary["fields"]["rating"], 1, "{name}");
        assert_eq!(summary["fields"]["species"], 1, "{name}");
        assert_eq!(summary["fields"]["individual"], 0, "{name}");
        assert_eq!(summary["fields"]["datetime"], 0, "{name}");
        // The renamed file loses its old species: that is the removal the user made.
        assert_eq!(summary["removed_values"], 1, "{name}");
    }
}
