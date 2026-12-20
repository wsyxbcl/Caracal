//! Clipboard payloads belong to one edit, even when pasted onto many files.
use crate::records::{ATTRIBUTES, Labels, Observation};
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
    pub rows: Vec<Observation>,
    pub fields: Vec<String>,
    pub description: Option<String>,
    pub keywords: Option<String>,
    pub rating: Option<i8>,
}

#[derive(Default, Serialize)]
pub struct PastePlan {
    changed: usize,
    conflicts: usize,
    fields: std::collections::BTreeMap<&'static str, usize>,
}

impl PastePlan {
    pub fn compare(
        &mut self,
        before: &Labels,
        after: &Labels,
        original: impl Fn() -> Vec<Observation>,
    ) {
        self.changed += 1;
        let mut lost = std::collections::BTreeSet::new();
        if before.description_conflict != after.description_conflict
            || (before.description.is_some() && before.description != after.description)
        {
            lost.insert("description");
        }
        if before.keywords.is_some() && before.keywords != after.keywords {
            lost.insert("keywords");
        }
        if before.rating.is_some_and(|v| v != 0) && before.rating != after.rating {
            lost.insert("rating");
        }
        if before.observations != after.observations {
            let source = original();
            let rows = after.observations.as_deref().unwrap_or(&source);
            for old in before.observations.as_deref().unwrap_or(&source) {
                let new = rows.iter().find(|o| match old.source {
                    Some(_) => old.source == o.source,
                    None => {
                        o.source.is_none()
                            && o.pair.species == old.pair.species
                            && o.pair.individual == old.pair.individual
                    }
                });
                if !old.pair.species.is_empty()
                    && new.is_none_or(|o| old.pair.species != o.pair.species)
                {
                    lost.insert("species");
                }
                if !old.pair.individual.is_empty()
                    && new.is_none_or(|o| old.pair.individual != o.pair.individual)
                {
                    lost.insert("individual");
                }
                for (i, field) in ATTRIBUTES.iter().enumerate() {
                    if !old.values[i].trim().is_empty()
                        && new.is_none_or(|o| old.values[i] != o.values[i])
                    {
                        lost.insert(*field);
                    }
                }
            }
        }
        if !lost.is_empty() {
            self.conflicts += 1;
        }
        for field in lost {
            *self.fields.entry(field).or_default() += 1;
        }
    }
}

impl Snapshot {
    // Imported custom values are transferable only within their original column.
    // Check once per batch, including when replaying saved edits.
    pub fn validate_choices(&self, records: &crate::records::Records) -> Result<()> {
        for (i, allowed, error) in [
            (1, &["female", "male"][..], "bad-sex"),
            (2, &["adult", "subadult", "juvenile"][..], "bad-stage"),
        ] {
            if !self.includes(ATTRIBUTES[i]) {
                continue;
            }
            let mut custom = std::collections::HashSet::new();
            for row in &self.rows {
                let raw = row.values[i].trim();
                if raw.is_empty() {
                    continue;
                }
                let mut seen = std::collections::HashSet::new();
                for item in raw.split('|').map(str::trim) {
                    if item.is_empty() || !seen.insert(item.to_ascii_lowercase()) {
                        bail!("{error}");
                    }
                    if !allowed.iter().any(|v| v.eq_ignore_ascii_case(item)) {
                        custom.insert(item);
                    }
                }
            }
            if custom.is_empty() {
                continue;
            }
            for &idx in records.all.iter().flat_map(|r| &r.rows) {
                for item in records
                    .table
                    .cell(idx, records.columns.attributes[i])
                    .split('|')
                {
                    custom.remove(item.trim());
                }
                if custom.is_empty() {
                    break;
                }
            }
            if !custom.is_empty() {
                bail!("{error}");
            }
        }
        Ok(())
    }

    fn includes(&self, field: &str) -> bool {
        self.fields.iter().any(|v| v == field)
    }

    pub fn paste(&self, next: &mut Labels, original: impl Fn() -> Vec<Observation>) -> Result<()> {
        if self.includes("description")
            && let Some(text) = self.description.as_deref().filter(|s| !s.trim().is_empty())
        {
            next.description = Some(text.into());
            next.description_conflict = false;
        }
        if self.includes("keywords")
            && let Some(words) = self.keywords.as_deref().filter(|s| !s.trim().is_empty())
        {
            next.keywords = Some(words.into());
        }
        if self.includes("rating")
            && let Some(rating) = self.rating
        {
            if !(-1..=5).contains(&rating) {
                bail!("bad-rating: invalid pasted rating");
            }
            next.rating = Some(rating);
        }
        let replace = self.includes("species");
        let ids = self.includes("individual");
        let attributes = ATTRIBUTES.map(|field| self.includes(field));
        if !(replace || ids || attributes.contains(&true)) {
            return Ok(());
        }

        let current = next.observations.get_or_insert_with(original);
        let mut matched = vec![false; current.len()];
        let mut replacement = Vec::new();
        // Never copy source row numbers. Only a target's own row can supply
        // its path, timestamps, deployment and other non-annotation columns.
        for (index, src) in self.rows.iter().enumerate() {
            // A selective paste need not match rows with nothing to transfer.
            let copy_id = ids && !src.pair.individual.is_empty();
            let copy_values = attributes
                .iter()
                .enumerate()
                .any(|(i, copy)| *copy && !src.values[i].trim().is_empty());
            if !(replace || copy_id || copy_values) {
                continue;
            }
            if self.rows[..index].iter().any(|o| {
                o.pair == src.pair || (replace && !ids && o.pair.species == src.pair.species)
            }) {
                bail!("ambiguous-paste: repeated source observation");
            }
            let pair = &src.pair;
            let same_species = |o: &Observation| o.pair.species == pair.species;
            let unique = self.rows.iter().filter(|o| same_species(o)).count() == 1;
            let mut candidates = current.iter().enumerate().filter(|(_, o)| o.pair == *pair);
            let mut found = candidates.next().map(|(i, _)| i);
            if candidates.next().is_some() || found.is_some_and(|i| matched[i]) {
                bail!("ambiguous-paste: repeated observation");
            }
            if found.is_none() && unique {
                let mut options = current.iter().enumerate().filter(|(_, o)| same_species(o));
                if let Some((i, o)) = options.next()
                    && options.next().is_none()
                    && (ids || pair.individual.is_empty() || o.pair.individual.is_empty())
                {
                    found = Some(i);
                }
            }
            if replace
                && found.is_none()
                && self.rows.len() == 1
                && current.len() == 1
                && current[0].pair.species.is_empty()
            {
                found = Some(0);
            }
            let mut row = if let Some(i) = found {
                matched[i] = true;
                current[i].clone()
            } else if replace {
                Observation {
                    source: None,
                    pair: Default::default(),
                    values: Default::default(),
                }
            } else {
                bail!("ambiguous-paste: no unique target");
            };
            if replace {
                row.pair.species.clone_from(&pair.species);
            }
            if copy_id {
                row.pair.individual.clone_from(&pair.individual);
            }
            for (i, copy) in attributes.iter().enumerate() {
                if *copy && !src.values[i].trim().is_empty() {
                    let value = src.values[i].trim();
                    if !matches!(i, 1 | 2) {
                        crate::edit::validate_attribute(ATTRIBUTES[i], value, &row.values[i])?;
                    }
                    value.clone_into(&mut row.values[i]);
                }
            }
            if replace {
                replacement.push(row);
            } else if let Some(i) = found {
                current[i] = row;
            }
        }
        if replace {
            if replacement.is_empty() || replacement.iter().all(|o| o.pair.species.is_empty()) {
                bail!("last-species: empty clipboard");
            }
            if current.iter().enumerate().any(|(i, o)| {
                !matched[i] && replacement.iter().any(|r| r.pair.species == o.pair.species)
            }) {
                bail!("ambiguous-paste: multiple targets");
            }
            if current.iter().any(|o| !o.pair.individual.is_empty())
                && replacement.iter().all(|o| o.pair.individual.is_empty())
            {
                bail!("last-individual: cannot remove the last individual");
            }
            if matched.contains(&false) && next.description_conflict {
                bail!("ambiguous-paste: conflicting notes");
            }
            *current = replacement;
        }
        next.pairs.clear();
        for row in current {
            if !next.pairs.contains(&row.pair) {
                next.pairs.push(row.pair.clone());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit::{Edit, History, Scope};
    use crate::records::{Filters, Records};
    use crate::table::Table;

    fn load(csv: &str) -> Records {
        Records::from_table(Table::parse(csv.as_bytes()).unwrap(), None).unwrap()
    }

    #[test]
    fn facets_use_one_observation_and_count_each_media_once() {
        let records = load(
            "path,species,individual,count,sex,life_stage,behavior,keywords,description\n/a.jpg,Fox,F1,2,female,adult|juvenile,Walking,rock|DEN,#Den 夜间\n/a.jpg,Owl,B1,1,male,adult,marking|walking,,#Bird\n/b.jpg,Fox,F2,3,male,adult,marking,rock,\n",
        );
        let mut f = Filters {
            species: vec!["Fox".into()],
            behavior: vec!["marking".into()],
            ..Default::default()
        };
        assert!(!records.keeps(0, &f));
        assert!(records.keeps(1, &f));
        f.behavior.push("walking".into());
        f.life_stage.push("juvenile".into());
        f.sex.push("female".into());
        f.min_count = Some(2);
        f.max_count = Some(2);
        f.has_note = Some(true);
        f.text = "夜间".into();
        f.keywords = vec!["rock".into(), "den".into()];
        assert_eq!(records.counts(&f).total, 1);
        assert!(records.keeps(0, &f));
        assert_eq!(
            records.counts(&f).keywords,
            vec![("bird".into(), 1), ("den".into(), 1), ("rock".into(), 1)]
        );
        assert!(
            records
                .counts(&Filters::default())
                .behavior
                .contains(&("walking".into(), 1))
        );
        f.individuals.push("B1".into());
        assert_eq!(records.counts(&f).total, 0);
    }

    #[test]
    fn batch_roundtrip_undo_and_writeback() {
        let mut records = load(
            "path,species,rating,behavior,datetime\n/a.jpg,Fox,5,feeding,2025-01-01\n/b.jpg,Hare,3,,2026-01-01\n/c.jpg,,1,,2026-02-02\n",
        );
        let mut history = History::default();
        let snapshot = Snapshot {
            fields: ["description", "keywords", "species", "behavior"]
                .map(String::from)
                .to_vec(),
            rows: records.original_observations(&records.all[0]),
            rating: Some(5),
            description: Some("雪".into()),
            keywords: Some("rock|den".into()),
        };
        records
            .apply(
                &mut history,
                Edit::Paste {
                    files: vec!["/b.jpg".into(), "/c.jpg".into()],
                    snapshot: Box::new(snapshot),
                },
            )
            .unwrap();
        assert_eq!(records.changed_count(), 2);
        let csv = records.export(&Scope::Changed);
        let restored = load(&csv);
        assert_eq!(
            restored.all[0].current.keywords.as_deref(),
            Some("rock|den")
        );
        assert!(csv.contains("/b.jpg,Fox,3,feeding,2026-01-01"));
        assert!(csv.contains("/c.jpg,Fox,1,feeding,2026-02-02"));
        let payload = restored.export(&Scope::Writeback(vec![0]));
        assert!(
            !payload.contains("rock") && !payload.contains("雪") && !payload.contains("feeding")
        );
        assert!(records.undo(&mut history));
        assert_eq!(records.changed_count(), 0);
    }

    #[test]
    fn ambiguous_paste_is_atomic() {
        let mut records = load(
            "path,species,individual,behavior\n/a.jpg,Fox,,feeding\n/b.jpg,Fox,F1,\n/c.jpg,Fox,F2,\n/c.jpg,Fox,F3,\n",
        );
        let mut history = History::default();
        let snapshot = Snapshot {
            fields: vec!["behavior".into()],
            rows: records.original_observations(&records.all[0]),
            description: None,
            keywords: None,
            rating: None,
        };
        let paste = Edit::Paste {
            files: vec!["/b.jpg".into(), "/c.jpg".into()],
            snapshot: Box::new(snapshot),
        };
        assert!(records.apply(&mut history, paste).is_err());
        assert_eq!(records.changed_count(), 0);
        assert!(history.edits().is_empty());
    }
    #[test]
    fn paste_preview_counts_files_and_replay_ignores_noops() {
        let mut r = load(
            "path,species,individual,count,behavior,description,keywords,sex,life_stage,rating\n/a.jpg,Fox,F1,2,feeding,note,one,unknown,young,4\n/b.jpg,Fox,F2,1,walking,draft,two,female,adult,3\n/c.jpg,Fox,,,,,,,,\n",
        );
        let mut h = History::default();
        let mut change = Edit::Paste {
            files: vec!["/a.jpg".into(), "/b.jpg".into(), "/c.jpg".into()],
            snapshot: Box::new(Snapshot {
                rows: r.original_observations(&r.all[0]),
                fields: [
                    "species",
                    "individual",
                    "count",
                    "behavior",
                    "description",
                    "keywords",
                    "sex",
                    "life_stage",
                    "rating",
                ]
                .map(String::from)
                .to_vec(),
                description: Some("note".into()),
                keywords: Some("one".into()),
                rating: Some(4),
            }),
        };
        let plan = r.paste_plan(&change).unwrap();
        assert_eq!((plan.changed, plan.conflicts), (2, 1));
        assert_eq!(plan.fields.len(), 8);
        assert!(plan.fields.values().all(|&n| n == 1));
        assert_eq!(r.changed_count(), 0);
        r.apply(&mut h, change.clone()).unwrap();
        assert!(
            r.export(&Scope::Changed)
                .contains("/c.jpg,Fox,F1,2,feeding,note,one,unknown,young,4")
        );
        r.apply(&mut h, change.clone()).unwrap();
        assert_eq!(h.edits().len(), 1);
        assert_eq!(r.replay(&[change.clone(), change.clone()], &mut h), 0);
        assert!(r.undo(&mut h));
        assert_eq!(r.changed_count(), 0);
        if let Edit::Paste { snapshot, .. } = &mut change {
            snapshot.rows[0].values[1] = "invented".into();
        }
        assert!(r.paste_plan(&change).is_err());
        assert!(r.apply(&mut h, change).is_err());
    }

    #[test]
    fn keyword_boundaries_and_invalidation() {
        let mut r = load(
            "path,species,description,keywords\n/a.jpg,Fox,#den cam#2 https://test/#link #雪地,rock\n",
        );
        let mut h = History::default();
        let words = |r: &Records| {
            r.counts(&Filters::default())
                .keywords
                .into_iter()
                .map(|(word, _)| word)
                .collect::<Vec<_>>()
        };
        assert_eq!(words(&r), ["den", "rock", "雪地"]);
        r.apply(
            &mut h,
            Edit::Description {
                files: vec!["/a.jpg".into()],
                text: "new #river".into(),
            },
        )
        .unwrap();
        assert_eq!(words(&r), ["river", "rock"]);
        r.apply(
            &mut h,
            Edit::Keywords {
                files: vec!["/a.jpg".into()],
                text: "".into(),
            },
        )
        .unwrap();
        assert_eq!(words(&r), ["river"]);
        assert!(r.undo(&mut h));
        assert_eq!(words(&r), ["river", "rock"]);
    }
}
