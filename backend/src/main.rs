mod export;
mod git_graph;
mod models;

// Both pipeline stages retain a separate buffer per worker.
fn worker_limit() -> usize {
    gix::parallel::num_threads(None).min(4)
}

fn main() -> anyhow::Result<()> {
    export::export_all()
}
