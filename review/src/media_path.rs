//! Matching the table's media paths to files picked with a folder upload
//! (`<input webkitdirectory>`, the fallback when the browser has no folder
//! handle). Camera folders reuse names (`IMG_0001.JPG` under every camera), so
//! a file name alone can show the wrong image. The rule: a table path matches
//! the picked file with the longest component-wise suffix in common, if that
//! file is the only one with that suffix.
//!
//! A tie is settled only one way: by a candidate whose path below the picked
//! folder matches the table all the way up. A Serval extract kept inside the
//! media folder (`serval_output/serval_extract/<name>/<camera>/<file>`) ends
//! exactly like the original, but its extra folders are not in the table's
//! path, while the original's are. Any other tie is reported, never guessed.
//!
//! From RocksBeGone (`rde-core/src/path.rs`, GPL-3.0-or-later), by the same
//! author, who licenses this copy to Caracal under Apache-2.0.

use std::collections::HashMap;

use serde::Serialize;

/// The outcome of matching one table path against the picked files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum PathMatch {
    /// Exactly one picked file has the longest matching suffix.
    Matched { picked: usize },
    /// No picked file has this file name.
    Unmatched,
    /// Several picked files tie for the longest suffix.
    Ambiguous,
}

/// Match each of `paths` to an index into `picked`, in order. A picked path
/// starts with the picked folder's own name, as `webkitRelativePath` does.
pub fn match_paths<S: AsRef<str>, T: AsRef<str>>(paths: &[S], picked: &[T]) -> Vec<PathMatch> {
    let picked_components: Vec<Vec<&str>> = picked.iter().map(|p| components(p.as_ref())).collect();
    // A shared suffix needs a shared file name, so only those are compared.
    let mut by_name: HashMap<&str, Vec<usize>> = HashMap::new();
    for (index, parts) in picked_components.iter().enumerate() {
        if let Some(name) = parts.last() {
            by_name.entry(name).or_default().push(index);
        }
    }
    paths
        .iter()
        .map(|path| {
            let parts = components(path.as_ref());
            let Some(candidates) = parts.last().and_then(|name| by_name.get(name)) else {
                return PathMatch::Unmatched;
            };
            let mut best_len = 0;
            let mut best: Vec<usize> = Vec::new();
            for &candidate in candidates {
                let len = common_suffix_len(&parts, &picked_components[candidate]);
                if len > best_len {
                    best_len = len;
                    best.clear();
                }
                if len == best_len {
                    best.push(candidate);
                }
            }
            if let [only] = best.as_slice() {
                return PathMatch::Matched { picked: *only };
            }
            // Everything below the picked folder (its first component) matched.
            let whole: Vec<usize> = best
                .iter()
                .copied()
                .filter(|&candidate| best_len + 1 >= picked_components[candidate].len())
                .collect();
            match whole.as_slice() {
                [only] => PathMatch::Matched { picked: *only },
                _ => PathMatch::Ambiguous,
            }
        })
        .collect()
}

fn components(path: &str) -> Vec<&str> {
    path.split(['/', '\\']).filter(|s| !s.is_empty()).collect()
}

fn common_suffix_len(a: &[&str], b: &[&str]) -> usize {
    a.iter().rev().zip(b.iter().rev()).take_while(|(x, y)| x == y).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn longest_unique_suffix_wins_and_ties_are_not_guessed() {
        let picked = [
            "data/DQ01/IMG_0001.JPG",
            "data/DQ02/IMG_0001.JPG",
            "data/DQ02/IMG_0002.JPG",
            "extract/DQ02/IMG_0002.JPG",
        ];
        let paths = [
            r"D:\survey\data\DQ01\IMG_0001.JPG",
            "/mnt/nas/survey/data/DQ02/IMG_0001.JPG",
            // Both copies end in DQ02/IMG_0002.JPG; data/ makes one longer.
            "/mnt/nas/survey/data/DQ02/IMG_0002.JPG",
            "/elsewhere/DQ02/IMG_0002.JPG",
            "/mnt/nas/survey/data/DQ03/IMG_0009.JPG",
        ];
        assert_eq!(
            match_paths(&paths, &picked),
            [
                PathMatch::Matched { picked: 0 },
                PathMatch::Matched { picked: 1 },
                PathMatch::Matched { picked: 2 },
                PathMatch::Ambiguous,
                PathMatch::Unmatched,
            ]
        );
    }

    #[test]
    fn an_extract_copy_inside_the_folder_does_not_hide_the_original() {
        // The shape that left 91 files unshown on a real archive.
        let table = "/run/media/x/aligned/ali202511/pl04_ali202511/pl04-IMG_0511.mp4";
        let original = "ali202511/pl04_ali202511/pl04-IMG_0511.mp4";
        let extract = "ali202511/serval_output/serval_extract/20260907_Snow leopard/ali202511/pl04_ali202511/pl04-IMG_0511.mp4";
        assert_eq!(match_paths(&[table], &[extract, original]), [PathMatch::Matched { picked: 1 }]);
        // The picked folder's own name need not be in the table's path.
        let renamed = ["backup/ali202511/pl04_ali202511/pl04-IMG_0511.mp4", "backup/ali202511/serval_output/x/ali202511/pl04_ali202511/pl04-IMG_0511.mp4"];
        assert_eq!(match_paths(&[table], &renamed), [PathMatch::Matched { picked: 0 }]);
        // Two copies that both sit where the table says, under different
        // picked roots, are still a tie.
        let twins = ["a/pl04_ali202511/pl04-IMG_0511.mp4", "b/pl04_ali202511/pl04-IMG_0511.mp4"];
        assert_eq!(match_paths(&[table], &twins), [PathMatch::Ambiguous]);
    }

    #[test]
    fn a_bare_name_matches_only_when_unique() {
        assert_eq!(match_paths(&["/x/a.jpg"], &["a.jpg"]), [PathMatch::Matched { picked: 0 }]);
        assert_eq!(match_paths(&["/x/a.jpg"], &["p/a.jpg", "q/a.jpg"]), [PathMatch::Ambiguous]);
    }
}
