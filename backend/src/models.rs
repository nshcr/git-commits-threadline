use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Debug, Clone, Serialize)]
pub struct GraphData {
    pub repo_name: String,
    pub total_commits: usize,
    pub branches: Vec<BranchInfo>,
    pub commits: Vec<CommitNode>,
    pub main_branch: String,
    pub authors: Vec<AuthorInfo>,
    pub mailmap: Mailmap,
    pub github_url: Option<String>,
}

/// Metadata file (meta.json) — everything except commits, plus chunk manifest.
#[derive(Debug, Clone, Serialize)]
pub struct GraphMeta {
    pub repo_name: String,
    pub total_commits: usize,
    pub branches: Vec<BranchInfo>,
    pub main_branch: String,
    pub authors: Vec<AuthorInfo>,
    pub mailmap: Mailmap,
    pub github_url: Option<String>,
    pub chunks: Vec<ChunkInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChunkInfo {
    pub index: usize,
    pub file: String,
    pub commit_count: usize,
}

/// Single chunk file content.
#[derive(Debug, Clone, Serialize)]
pub struct ChunkData<'a> {
    pub index: usize,
    pub commits: &'a [CommitNode],
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchInfo {
    pub name: String,
    pub color: String,
    pub tip_hash: String,
    pub is_main: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthorInfo {
    pub name: String,
    pub email: String,
    pub commit_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Mailmap {
    pub aliases: std::collections::HashMap<String, String>,
    pub names: std::collections::HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommitAuthor {
    pub name: Arc<str>,
    pub email: Arc<str>,
    pub role: AuthorRole,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthorRole {
    Author,
    CoAuthor,
    Committer,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitNode {
    #[serde(flatten, serialize_with = "serialize_hashes")]
    pub hash: gix::ObjectId,
    #[serde(serialize_with = "serialize_parents")]
    pub parent_hashes: gix::traverse::commit::ParentIds,
    pub authors: Vec<CommitAuthor>,
    pub author_name: Arc<str>,
    pub author_email: Arc<str>,
    pub timestamp: i64,
    #[serde(serialize_with = "serialize_date")]
    pub author_date: i64,
    pub committer_name: Arc<str>,
    pub committer_email: Arc<str>,
    #[serde(serialize_with = "serialize_date")]
    pub committer_date: i64,
    pub message: String,
    pub branches: Vec<String>,
    pub original_branch: Arc<str>,
    pub is_merge: bool,
    pub child_count: usize,
    pub is_main_tip: bool,
    pub is_root: bool,
}

// Keep IDs in the walk's compact form until writing the chunk. Git's
// one-parent case fits inline, and the JSON still contains hexadecimal IDs.
fn serialize_hashes<S: serde::Serializer>(
    hash: &gix::ObjectId,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeStruct;
    let mut buf = gix::hash::Kind::hex_buf();
    let hex = hash.hex_to_buf(&mut buf);
    let mut fields = serializer.serialize_struct("Hashes", 2)?;
    fields.serialize_field("hash", hex)?;
    fields.serialize_field("short_hash", &hex[..7])?;
    fields.end()
}

fn serialize_parents<S: serde::Serializer>(
    parents: &[gix::ObjectId],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeSeq;
    let mut seq = serializer.serialize_seq(Some(parents.len()))?;
    let mut buf = gix::hash::Kind::hex_buf();
    for id in parents {
        seq.serialize_element(id.hex_to_buf(&mut buf))?;
    }
    seq.end()
}

fn serialize_date<S: serde::Serializer>(&secs: &i64, serializer: S) -> Result<S::Ok, S::Error> {
    let days = secs / 86400;
    let time_of_day = secs % 86400;
    let hours = time_of_day / 3600;
    let minutes = (time_of_day % 3600) / 60;
    let seconds = time_of_day % 60;
    let (year, month, day) = days_to_ymd(days);
    serializer.collect_str(&format_args!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        year, month, day, hours, minutes, seconds
    ))
}

fn days_to_ymd(days: i64) -> (i64, u32, u32) {
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y, m, d)
}
