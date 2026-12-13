use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::Arc;

use anyhow::{Context, Result};
use gix::objs::commit::ref_iter::Token;
use gix::revision::walk::Sorting;
use gix::traverse::commit::simple::CommitTimeOrder;

use crate::models::{
    AuthorInfo, AuthorRole, BranchInfo, CommitAuthor, CommitNode, GraphData, Mailmap,
};

#[rustfmt::skip]
const BRANCH_PALETTE: &[&str] = &[
    // Vivid reds / pinks
    "#ff4444", "#ff4da6", "#e84393", "#c44569",
    // Vivid oranges / yellows
    "#ff8c00", "#ffa502", "#eccc68", "#fdcb6e",
    // Greens
    "#2ed573", "#20bf6b", "#44bd32", "#6ab04c",
    // Cyans / teals
    "#00cec9", "#00d2d3", "#1289a7", "#22a6b3",
    // Blues
    "#1e90ff", "#0984e3", "#4a69bd", "#0652dd",
    // Indigos / violets
    "#5352ed", "#6c5ce7", "#8854d0", "#7e57c2",
    // Purples / magentas
    "#9c88ff", "#f368e0", "#a29bfe", "#da77f2",
    // Classic Kelly colors (dark-bg friendly)
    "#e6194b", "#3cb44b", "#4363d8", "#f58231",
    "#911eb4", "#42d4f4", "#f032e6", "#bfef45",
    "#469990", "#9A6324", "#aaffc3", "#808000",
    "#ffd8b1", "#a9a9a9", "#dcbeff", "#fabed4",
    // Additional distinctive
    "#ff6b81", "#7bed9f", "#70a1ff", "#b8e994",
    "#55efc4", "#fd79a8", "#e17055", "#00b894",
    "#d63031", "#74b9ff", "#a3cb38", "#ff7675",
];

pub fn build_graph(repo_path: &Path) -> Result<GraphData> {
    let mut repo = gix::discover(repo_path).context("Failed to open git repository")?;
    // Time-ordered walks look up queued parents before visiting them.
    // Reuse their decoded bytes without caching the entire history.
    let commit_graph = repo.commit_graph_if_enabled().ok().flatten();
    if commit_graph.is_none() {
        repo.object_cache_size_if_unset(2 * 1024 * 1024);
    }
    let mailmap = read_mailmap(repo_path);

    // Collect all branches (local + remote)
    let references = repo.references().context("Failed to access references")?;
    let mut branches_raw: Vec<(String, gix::ObjectId)> = Vec::new();

    // Local branches
    for reference in references
        .local_branches()
        .context("Failed to list branches")?
        .flatten()
    {
        let name = reference.name().shorten().to_string();
        let oid = reference
            .into_fully_peeled_id()
            .context("Failed to peel reference")?
            .detach();
        branches_raw.push((name, oid));
    }

    let mut branch_names: HashSet<_> = branches_raw.iter().map(|(name, _)| name.clone()).collect();
    // Remote branches (refs/remotes/*)
    let references = repo.references().context("Failed to access references")?;
    for reference in references
        .remote_branches()
        .context("Failed to list remote branches")?
        .flatten()
    {
        let full = reference.name().shorten().to_string();
        let oid = reference
            .into_fully_peeled_id()
            .context("Failed to peel reference")?
            .detach();
        if full.ends_with("/HEAD") {
            continue;
        }
        let short = full.split_once('/').map_or("", |(_, short)| short);
        if branch_names.contains(short) {
            continue;
        }
        branch_names.insert(full.clone());
        branches_raw.push((full, oid));
    }

    drop(branch_names);
    if branches_raw.is_empty() {
        anyhow::bail!("No branches found in repository");
    }

    // Identify main branch
    let main_branch_name = detect_main_branch(&repo, &branches_raw)?;

    // Walk all commits from all branch tips
    let tip_ids = branches_raw.iter().map(|(_, id)| *id);

    let indexed = commit_graph.is_some();
    let walk = repo
        .rev_walk(tip_ids)
        .with_commit_graph(commit_graph)
        .sorting(Sorting::ByCommitTime(CommitTimeOrder::NewestFirst))
        .all()
        .context("Failed to start revision walk")?;

    let mut indices = HashMap::new();
    let mut commits = read_commits(walk, &mut indices, &main_branch_name, indexed)?;
    let total_commits = commits.len();

    // Build BranchInfo list
    let branches: Vec<BranchInfo> = branches_raw
        .iter()
        .enumerate()
        .map(|(i, (name, tip_oid))| BranchInfo {
            name: name.clone(),
            color: if name == &main_branch_name {
                "#8b949e".to_string()
            } else {
                BRANCH_PALETTE[i % BRANCH_PALETTE.len()].to_string()
            },
            tip_hash: tip_oid.to_string(),
            is_main: name == &main_branch_name,
        })
        .collect();

    populate_topology(&mut commits, indices, &branches_raw, &main_branch_name);
    // Sort compact (timestamp, index) pairs, preserving walk order on ties.
    commits.sort_by_cached_key(|c| c.timestamp);

    // Each commit contains unique, normalized author emails.
    let mut email_to_names: HashMap<&str, HashMap<&str, usize>> = HashMap::new();
    for commit in &commits {
        for author in &commit.authors {
            let names = email_to_names.entry(&author.email).or_default();
            *names.entry(&author.name).or_insert(0) += 1;
        }
    }
    let mut authors: Vec<AuthorInfo> = email_to_names
        .into_iter()
        .map(|(email, names)| {
            let total: usize = names.values().sum();
            let name = names
                .into_iter()
                .max_by_key(|(_, count)| *count)
                .map(|(n, _)| n)
                .unwrap_or_default();
            AuthorInfo {
                name: name.to_owned(),
                email: email.to_owned(),
                commit_count: total,
            }
        })
        .collect();
    authors.sort_by_key(|author| std::cmp::Reverse(author.commit_count));

    // Derive repo name
    let repo_name = repo_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "unknown".to_string());

    let github_url = extract_github_url(&repo);

    Ok(GraphData {
        repo_name,
        total_commits,
        branches,
        commits,
        main_branch: main_branch_name,
        authors,
        mailmap,
        github_url,
    })
}

fn read_commits(
    walk: gix::revision::Walk<'_>,
    indices: &mut HashMap<gix::ObjectId, usize>,
    main: &str,
    indexed: bool,
) -> Result<Vec<CommitNode>> {
    let main: Arc<str> = Arc::from(main);
    let repo = walk.repo();
    let mut entries = walk.fuse().filter_map(|result| {
        let info = match result.context("Failed to read commit during walk") {
            Ok(info) => info,
            Err(err) => return Some(Err(err)),
        };
        let index = indices.len();
        let std::collections::hash_map::Entry::Vacant(entry) = indices.entry(info.id) else {
            return None;
        };
        entry.insert(index);
        Some(Ok(info.detach()))
    });
    let workers = crate::worker_limit();
    if !indexed || workers == 1 {
        // Without a commit-graph, reuse the walk's cached object before it is evicted.
        let mut strings = HashSet::new();
        return entries
            .map(|info| read_commit(repo, info?, &main, &mut strings))
            .collect();
    }

    // The commit-graph provides topology without inflating full objects. Decode
    // bounded batches concurrently, joining in walk order to preserve time ties.
    std::thread::scope(|scope| {
        let mut jobs = VecDeque::new();
        let mut commits = Vec::new();
        loop {
            while jobs.len() < workers {
                let batch = entries.by_ref().take(2048).collect::<Result<Vec<_>>>()?;
                if batch.is_empty() {
                    break;
                }
                let repo = repo.clone();
                let main = &main;
                jobs.push_back(std::thread::Builder::new().spawn_scoped(scope, move || {
                    let mut strings = HashSet::new();
                    batch
                        .into_iter()
                        .map(|info| read_commit(&repo, info, main, &mut strings))
                        .collect::<Result<Vec<_>>>()
                })?);
            }
            let Some(job) = jobs.pop_front() else {
                return Ok(commits);
            };
            let mut batch = job
                .join()
                .map_err(|_| anyhow::anyhow!("Commit reader panicked"))??;
            commits.append(&mut batch);
        }
    })
}

fn read_commit(
    repo: &gix::Repository,
    info: gix::traverse::commit::Info,
    default_branch: &Arc<str>,
    strings: &mut HashSet<Arc<str>>,
) -> Result<CommitNode> {
    let hash = info.id;
    let parent_hashes = info.parent_ids;
    let timestamp = info.commit_time.unwrap_or(0);

    let commit = repo
        .find_commit(info.id)
        .context("Failed to find commit object")?;
    // Continue through the headers once, including on signed commits.
    let mut tokens = commit.iter();
    let author = loop {
        if let Token::Author { signature } = tokens
            .next()
            .context("Missing author")?
            .context("Failed to read author")?
        {
            break signature.trim();
        }
    };
    let author_name = intern(strings, &String::from_utf8_lossy(author.name));
    let author_email = String::from_utf8_lossy(author.email);
    let author_date = author.seconds();

    let Token::Committer { signature } = tokens
        .next()
        .context("Missing committer")?
        .context("Failed to read committer")?
    else {
        anyhow::bail!("Missing committer");
    };
    let committer = signature.trim();
    let committer_name = intern(strings, &String::from_utf8_lossy(committer.name));
    let committer_email = intern(strings, &String::from_utf8_lossy(committer.email));
    let committer_date = committer.seconds();

    let (message, trailer_co_authors) = tokens
        .message()
        .map(|raw| parse_commit_message(raw))
        .unwrap_or_default();

    let mut authors = Vec::with_capacity(1 + trailer_co_authors.len());
    let primary_email = intern(strings, &normalize_email(&author_email));
    if !primary_email.is_empty() {
        authors.push(CommitAuthor {
            name: display_name(strings, &author_name, &primary_email),
            email: primary_email.clone(),
            role: AuthorRole::Author,
        });
    }
    if !trailer_co_authors.is_empty() {
        let mut seen_emails = HashSet::new();
        seen_emails.insert(primary_email.clone());
        for mut co in trailer_co_authors {
            co.email = intern(strings, &normalize_email(&co.email));
            if !co.email.is_empty() && seen_emails.insert(co.email.clone()) {
                co.name = display_name(strings, &co.name, &co.email);
                authors.push(co);
            }
        }
    }

    Ok(CommitNode {
        is_merge: parent_hashes.len() > 1,
        is_root: parent_hashes.is_empty(),
        child_count: 0,
        is_main_tip: false,
        branches: Vec::new(),
        original_branch: default_branch.clone(),
        hash,
        parent_hashes,
        authors,
        author_name,
        author_email: primary_email,
        timestamp,
        author_date,
        committer_name,
        committer_email,
        committer_date,
        message,
    })
}

fn populate_topology(
    commits: &mut [CommitNode],
    indices: HashMap<gix::ObjectId, usize>,
    branches: &[(String, gix::ObjectId)],
    main: &str,
) {
    let mut children = vec![0; commits.len()];
    let mut first_parent = vec![None; commits.len()];
    for (i, commit) in commits.iter().enumerate() {
        for (position, hash) in commit.parent_hashes.iter().enumerate() {
            if let Some(&parent) = indices.get(hash) {
                children[parent] += 1;
                if position == 0 {
                    first_parent[i] = Some(parent);
                }
            }
        }
    }
    let tips: Vec<_> = branches
        .iter()
        .filter_map(|(name, id)| Some((*indices.get(id)?, name.as_str())))
        .collect();
    drop(indices);

    for &(i, name) in &tips {
        commits[i].branches.push(name.to_owned());
        commits[i].is_main_tip |= name == main;
    }
    let assignments = assign_branches(&first_parent, &tips, main);
    let mut names = HashSet::new();
    for (i, commit) in commits.iter_mut().enumerate() {
        commit.child_count = children[i];
        if assignments[i] != main {
            commit.original_branch = intern(&mut names, assignments[i]);
        }
    }
}

fn assign_branches<'a>(
    first_parent: &[Option<usize>],
    tips: &[(usize, &'a str)],
    main: &'a str,
) -> Vec<&'a str> {
    let mut assigned = vec![None; first_parent.len()];
    let mut current = tips.iter().find(|(_, name)| *name == main).map(|&(i, _)| i);
    while let Some(i) = current {
        assigned[i] = Some(main);
        current = first_parent[i];
    }

    // Breadth-first traversal from all tips visits the closest tip first.
    // FIFO preserves branch order for ties. Once two paths meet, the winner
    // also wins every remaining first-parent ancestor on their shared path.
    let mut queue: VecDeque<_> = tips.iter().copied().collect();
    while let Some((i, name)) = queue.pop_front() {
        if assigned[i].is_some() {
            continue;
        }
        assigned[i] = Some(name);
        if let Some(parent) = first_parent[i] {
            queue.push_back((parent, name));
        }
    }
    assigned
        .into_iter()
        .map(|name| name.unwrap_or(main))
        .collect()
}

fn extract_github_url(repo: &gix::Repository) -> Option<String> {
    let remote_names = repo.remote_names();
    for name in remote_names.iter() {
        let Ok(remote) = repo.find_remote(name) else {
            continue;
        };
        let Some(url_obj) = remote.url(gix::remote::Direction::Fetch) else {
            continue;
        };
        let url_str = url_obj.to_bstring().to_string();
        if let Some(gh_url) = parse_github_url(&url_str) {
            return Some(gh_url);
        }
    }
    None
}

fn parse_github_url(url: &str) -> Option<String> {
    // https://github.com/owner/repo or https://github.com/owner/repo.git
    if let Some(rest) = url
        .strip_prefix("https://github.com/")
        .or_else(|| url.strip_prefix("http://github.com/"))
    {
        let path = rest.trim_end_matches(".git");
        let mut parts = path.splitn(2, '/');
        let owner = parts.next().unwrap_or("");
        let repo = parts.next().unwrap_or("");
        if !owner.is_empty() && !repo.is_empty() {
            return Some(format!("https://github.com/{owner}/{repo}"));
        }
    }
    // git@github.com:owner/repo.git
    if let Some(rest) = url.strip_prefix("git@github.com:") {
        let path = rest.trim_end_matches(".git");
        let mut parts = path.splitn(2, '/');
        let owner = parts.next().unwrap_or("");
        let repo = parts.next().unwrap_or("");
        if !owner.is_empty() && !repo.is_empty() {
            return Some(format!("https://github.com/{owner}/{repo}"));
        }
    }
    None
}

fn detect_main_branch(
    repo: &gix::Repository,
    branches: &[(String, gix::ObjectId)],
) -> Result<String> {
    for preferred in &["main", "master"] {
        if branches.iter().any(|(name, _)| name == preferred) {
            return Ok(preferred.to_string());
        }
    }
    if let Ok(Some(head_ref)) = repo.head_ref() {
        return Ok(head_ref.name().shorten().to_string());
    }
    Ok(branches[0].0.clone())
}

fn parse_commit_message(raw: &[u8]) -> (String, Vec<CommitAuthor>) {
    // Skip leading blank lines before gix splits the title at the first blank line.
    let m = gix::objs::commit::MessageRef::from_bytes(raw.trim_ascii_start());
    let message = String::from_utf8_lossy(m.title).trim().to_string();
    let mut parsed: Vec<CommitAuthor> = Vec::new();
    if let Some(body) = m.body() {
        for trailer in body.trailers().co_authored_by() {
            let value = String::from_utf8_lossy(trailer.value.as_ref());
            if let Some((name, email)) = parse_name_email(&value) {
                parsed.push(CommitAuthor {
                    name: name.into(),
                    email: email.into(),
                    role: AuthorRole::CoAuthor,
                });
            }
        }
    }
    (message, parsed)
}

fn parse_name_email(input: &str) -> Option<(String, String)> {
    let lt = input.rfind('<')?;
    let gt = input[lt..].find('>')? + lt;
    if gt <= lt + 1 {
        return None;
    }
    let name = input[..lt].trim().to_string();
    let email = input[lt + 1..gt].trim().to_string();
    if email.is_empty() {
        return None;
    }
    Some((name, email))
}

fn normalize_email(email: &str) -> String {
    email.trim().to_lowercase()
}

fn display_name(strings: &mut HashSet<Arc<str>>, name: &str, email: &Arc<str>) -> Arc<str> {
    let name = name.trim();
    if name.is_empty() {
        email.clone()
    } else {
        intern(strings, name)
    }
}

fn intern(strings: &mut HashSet<Arc<str>>, value: &str) -> Arc<str> {
    if let Some(existing) = strings.get(value) {
        return existing.clone();
    }
    let value: Arc<str> = Arc::from(value);
    strings.insert(value.clone());
    value
}

fn read_mailmap(repo_path: &Path) -> Mailmap {
    let path = repo_path.join(".mailmap");
    let Ok(content) = fs::read_to_string(&path) else {
        return Mailmap::default();
    };

    let mut aliases: HashMap<String, String> = HashMap::new();
    let mut names: HashMap<String, String> = HashMap::new();

    for raw_line in content.lines() {
        let line = strip_mailmap_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        let identities = parse_mailmap_identities(line);
        if identities.is_empty() {
            continue;
        }
        let canon = &identities[0];
        let canonical_email = normalize_email(&canon.email);
        if canonical_email.is_empty() {
            continue;
        }
        if let Some(name) = canon
            .name
            .as_ref()
            .map(|n| n.trim())
            .filter(|n| !n.is_empty())
        {
            names.insert(canonical_email.clone(), name.to_string());
        }
        if identities.len() >= 2 {
            let alias = &identities[1];
            let alias_email = normalize_email(&alias.email);
            if !alias_email.is_empty() && alias_email != canonical_email {
                aliases.insert(alias_email, canonical_email.clone());
            }
        }
    }

    // Resolve alias chains to their final canonical email.
    let alias_keys: Vec<String> = aliases.keys().cloned().collect();
    for key in alias_keys {
        if let Some(target) = resolve_alias(&key, &aliases) {
            if target == key {
                aliases.remove(&key);
            } else {
                aliases.insert(key, target);
            }
        }
    }

    // Attach canonical names to their final canonical email.
    let name_pairs: Vec<(String, String)> = names.into_iter().collect();
    let mut resolved_names: HashMap<String, String> = HashMap::new();
    for (email, name) in name_pairs {
        let target = resolve_alias(&email, &aliases).unwrap_or(email.clone());
        resolved_names.insert(target, name);
    }

    Mailmap {
        aliases,
        names: resolved_names,
    }
}

struct MailmapIdentity {
    name: Option<String>,
    email: String,
}

fn strip_mailmap_comment(line: &str) -> &str {
    let mut in_angle = false;
    for (idx, ch) in line.char_indices() {
        match ch {
            '<' => in_angle = true,
            '>' => in_angle = false,
            '#' if !in_angle => return &line[..idx],
            _ => {}
        }
    }
    line
}

fn parse_mailmap_identities(line: &str) -> Vec<MailmapIdentity> {
    let mut out = Vec::new();
    let mut idx = 0;
    let mut name_start = 0;
    while let Some(lt_rel) = line[idx..].find('<') {
        let lt = idx + lt_rel;
        let Some(gt_rel) = line[lt + 1..].find('>') else {
            break;
        };
        let gt = lt + 1 + gt_rel;
        let name_part = line[name_start..lt].trim();
        let email = line[lt + 1..gt].trim();
        if !email.is_empty() {
            out.push(MailmapIdentity {
                name: if name_part.is_empty() {
                    None
                } else {
                    Some(name_part.to_string())
                },
                email: email.to_string(),
            });
        }
        idx = gt + 1;
        name_start = idx;
    }
    out
}

fn resolve_alias(email: &str, aliases: &HashMap<String, String>) -> Option<String> {
    let mut current = normalize_email(email);
    if current.is_empty() {
        return None;
    }
    let mut seen: HashSet<String> = HashSet::new();
    while let Some(next) = aliases.get(&current) {
        if !seen.insert(current.clone()) {
            break;
        }
        current = next.clone();
    }
    Some(current)
}

#[cfg(test)]
mod tests {
    use super::{assign_branches, parse_commit_message};

    #[test]
    fn leading_blank_lines_preserve_title_and_trailer_only_body() {
        let (title, coauthors) = parse_commit_message(
            b"\n\nFirst line\nsecond line\n\nCo-authored-by: Ada <ada@example.org>\n",
        );
        assert_eq!(title, "First line\nsecond line");
        assert_eq!(coauthors.len(), 1);
        assert_eq!(coauthors[0].email.as_ref(), "ada@example.org");
    }

    #[test]
    fn nearest_tip_wins_with_main_priority_and_stable_ties() {
        // long -> 7 -> 6 -> 2, left -> 3 -> 2, right -> 4 -> 2.
        // Commit 5 is reachable only via a merge's second parent.
        let first_parent = [
            None,
            Some(0),
            Some(0),
            Some(2),
            Some(2),
            Some(0),
            Some(2),
            Some(6),
        ];
        let tips = [
            (7, "long"),
            (3, "left"),
            (4, "right"),
            (3, "alias"),
            (0, "old"),
            (1, "main"),
        ];
        assert_eq!(
            assign_branches(&first_parent, &tips, "main"),
            ["main", "main", "left", "left", "right", "main", "long", "long"]
        );
    }
}
