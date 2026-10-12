//! Which directory level of a media path names the deployment, by Serval's
//! rule. Shared by the time analysis (`data.rs`) and the review panel, so the
//! two cannot disagree about a table.

use anyhow::{Context, Result, bail};

fn normalize_path_separators(path: &str) -> String {
    path.replace('\\', "/")
}

/// The directory levels of a path that can serve as the deployment, in
/// split-index order starting at 1. The root/prefix (index 0) and the file name
/// (last component) are excluded, mirroring `deployment_from_path`.
pub fn get_path_levels(path: String) -> Vec<String> {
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
pub fn detect_deployment_path_index<I, S>(paths: I) -> Option<i32>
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

pub fn deployment_from_path(path: &str, deploy_path_index: i32) -> Result<String> {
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
