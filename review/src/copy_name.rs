//! The name a media file gets when Review copies it into one flat folder:
//! `{species}__{individuals}__{deployment}__{file name}`. The tags follow
//! `serval extract --rename` (Serval's `rename_prefixes`): each field sorted
//! and joined by "+", capped near 100 bytes with "+N more", dots dropped and
//! characters some file systems reject replaced; no individual leaves its
//! field out, and no species is "untagged". The deployment keeps camera
//! file names, which repeat across deployments, apart.

use std::collections::BTreeSet;

use crate::records::Record;

pub fn copy_name(record: &Record) -> String {
    let field = |values: Vec<&str>| {
        let set: BTreeSet<String> = values.into_iter().map(file_name_part).filter(|v| !v.is_empty()).collect();
        join_capped(&set)
    };
    let species = field(record.current.species());
    let mut name = if species.is_empty() { "untagged".to_string() } else { species };
    name.push_str("__");
    for part in [field(record.current.individuals()), file_name_part(&record.deployment)] {
        if !part.is_empty() {
            name.push_str(&part);
            name.push_str("__");
        }
    }
    name.push_str(&record.name);
    name
}

/// A tag as part of a file name: no dots and no characters that some file
/// systems reject (Serval's `file_name_part`).
fn file_name_part(tag: &str) -> String {
    tag.chars()
        .filter(|c| *c != '.')
        .map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() { '_' } else { c })
        .collect::<String>()
        .trim()
        .to_string()
}

/// Join with "+", ending in "+N more" once the field would pass ~100 bytes
/// (Serval's `join_capped`).
fn join_capped(values: &BTreeSet<String>) -> String {
    const MAX_BYTES: usize = 100;
    let mut joined = String::new();
    for (i, value) in values.iter().enumerate() {
        if !joined.is_empty() && joined.len() + 1 + value.len() > MAX_BYTES {
            joined.push_str(&format!("+{} more", values.len() - i));
            break;
        }
        if !joined.is_empty() {
            joined.push('+');
        }
        joined.push_str(value);
    }
    joined
}

#[cfg(test)]
mod tests {
    use crate::edit::{Edit, History};
    use crate::records::Records;
    use crate::table::Table;

    use super::copy_name;

    fn names(csv: &str) -> Vec<String> {
        let records = Records::from_table(Table::parse(csv.as_bytes()).unwrap(), None).unwrap();
        records.all.iter().map(copy_name).collect()
    }

    #[test]
    fn tags_then_deployment_then_the_file_name() {
        let csv = "path,deployment,species,individual\n\
                   /d/DQ6061/IMG_0001.JPG,DQ6061,Tibetan fox,F03\n\
                   /d/DQ6061/IMG_0001.JPG,DQ6061,Plateau pika,\n\
                   /d/DQ6061/IMG_0002.JPG,DQ6061,雪豹,\n\
                   /d/DQ6062/IMG_0001.JPG,DQ6062,,\n";
        assert_eq!(
            names(csv),
            [
                "Plateau pika+Tibetan fox__F03__DQ6061__IMG_0001.JPG",
                "雪豹__DQ6061__IMG_0002.JPG",
                "untagged__DQ6062__IMG_0001.JPG",
            ]
        );
    }

    #[test]
    fn unsafe_characters_dots_and_long_lists() {
        let many: Vec<String> = (0..30).map(|i| format!("Species {i:02}")).collect();
        let mut csv = String::from("path,deployment,species,individual\n");
        csv.push_str("/d/a/x.jpg,cam:1,Canis l. familiaris,A/B?\n");
        for species in &many {
            csv.push_str(&format!("/d/a/y.jpg,cam1,{species},\n"));
        }
        let names = names(&csv);
        assert_eq!(names[0], "Canis l familiaris__A_B___cam_1__x.jpg");
        // 9 names of 10 bytes fit in 100 with their "+": the rest is counted.
        assert!(names[1].starts_with("Species 00+Species 01+"), "{}", names[1]);
        assert!(names[1].contains("+Species 08+21 more__cam1__y.jpg"), "{}", names[1]);
    }

    #[test]
    fn uses_the_tags_as_edited() {
        let csv = "path,deployment,species,individual\n/d/a/x.jpg,cam1,Fox,\n";
        let mut records = Records::from_table(Table::parse(csv.as_bytes()).unwrap(), None).unwrap();
        let mut history = History::default();
        let edit = Edit::RenameSpecies { files: vec!["/d/a/x.jpg".into()], from: "Fox".into(), to: "Wolf".into() };
        records.apply(&mut history, edit).unwrap();
        assert_eq!(copy_name(&records.all[0]), "Wolf__cam1__x.jpg");
    }
}
