use serde::{Deserialize, Serialize};
use std::rc::Rc;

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
    pub name: Rc<str>,
    pub email: Rc<str>,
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
    #[serde(serialize_with = "serialize_hash")]
    pub hash: gix::ObjectId,
    pub short_hash: String,
    #[serde(serialize_with = "serialize_parents")]
    pub parent_hashes: gix::traverse::commit::ParentIds,
    pub authors: Vec<CommitAuthor>,
    pub author_name: Rc<str>,
    pub author_email: Rc<str>,
    pub timestamp: i64,
    pub author_date: String,
    pub committer_name: Rc<str>,
    pub committer_email: Rc<str>,
    pub committer_date: String,
    pub message: String,
    pub branches: Vec<String>,
    pub original_branch: Rc<str>,
    pub is_merge: bool,
    pub child_count: usize,
    pub is_main_tip: bool,
    pub is_root: bool,
}

// Keep IDs in the walk's compact form until writing the chunk. Git's
// one-parent case fits inline, and the JSON still contains hexadecimal IDs.
fn serialize_hash<S: serde::Serializer>(
    hash: &gix::ObjectId,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(hash.hex_to_buf(&mut gix::hash::Kind::hex_buf()))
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
