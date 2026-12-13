use std::fs;
use std::io::Write;
use std::process::{Command, Stdio};

use serde_json::Value;

#[test]
fn indexed_and_unindexed_exports_preserve_walk_order_for_timestamp_ties() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let repo = root.path().join("repos/test");
    let frontend = root.path().join("frontend/dist");
    fs::create_dir_all(&repo)?;
    fs::create_dir_all(&frontend)?;
    fs::write(frontend.join("graph.html"), "")?;
    fs::write(frontend.join("index.html"), "")?;

    let git = || {
        let mut git = Command::new("git");
        git.current_dir(&repo)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", root.path().join("empty.gitconfig"))
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_COMMON_DIR")
            .env_remove("GIT_OBJECT_DIRECTORY")
            .args(["-c", "gc.auto=0"]);
        git
    };
    assert!(git()
        .args([
            "init",
            "--quiet",
            "--bare",
            "--object-format=sha1",
            "-b",
            "main"
        ])
        .status()?
        .success());
    assert!(git()
        .args(["config", "--local", "core.commitGraph", "true"])
        .status()?
        .success());
    let mut import = git()
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .spawn()?;
    let mut input = import.stdin.take().unwrap();
    // Same timestamp throughout, spanning reader batches and two chunk boundaries.
    for i in 0..5001 {
        writeln!(input, "commit refs/heads/main\ncommitter Ada <ada@example.org> 1600000000 +0000\ndata 5\n{i:04}\n")?;
    }
    drop(input);
    assert!(import.wait()?.success());

    let export = || -> anyhow::Result<Vec<String>> {
        let status = Command::new(env!("CARGO_BIN_EXE_git-commits-threadline"))
            .current_dir(root.path())
            .status()?;
        assert!(status.success());
        let dir = root.path().join("dist/test/data");
        let meta: Value = serde_json::from_slice(&fs::read(dir.join("meta.json"))?)?;
        let mut files = Vec::new();
        let mut expected = (0..5001).rev();
        for (index, entry) in meta["chunks"].as_array().unwrap().iter().enumerate() {
            let file = entry["file"].as_str().unwrap();
            files.push(file.to_owned());
            let chunk: Value = serde_json::from_slice(&fs::read(dir.join(file))?)?;
            assert_eq!(entry["index"], index);
            assert_eq!(chunk["index"], index);
            let commits = chunk["commits"].as_array().unwrap();
            assert_eq!(entry["commit_count"], commits.len());
            for commit in commits {
                assert_eq!(
                    commit["message"],
                    format!("{:04}", expected.next().unwrap())
                );
                assert_eq!(commit["short_hash"], &commit["hash"].as_str().unwrap()[..7]);
                assert_eq!(commit["author_date"], "2020-09-13T12:26:40Z");
            }
        }
        assert_eq!(expected.next(), None);
        Ok(files)
    };
    assert!(gix::discover(&repo)?.commit_graph_if_enabled()?.is_none());
    let original = export()?;
    assert_eq!(original.len(), 3);
    assert!(git()
        .args(["commit-graph", "write", "--reachable"])
        .status()?
        .success());
    assert!(gix::discover(&repo)?.commit_graph_if_enabled()?.is_some());
    assert_eq!(export()?, original);
    Ok(())
}
