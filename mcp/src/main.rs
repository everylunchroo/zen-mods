//! zen-mcp: an MCP server (stdio) that controls a running Zen Browser through the zen-mods bridge.

mod bridge;
mod http;
mod rpc;
mod tools;

use std::io::{self, BufRead, Write};

fn main() -> io::Result<()> {
    let server = rpc::Server::new(bridge::HttpBridge);
    let stdin = io::stdin().lock();
    let mut stdout = io::stdout().lock();
    for line in stdin.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        if let Some(reply) = server.handle_line(&line) {
            stdout.write_all(reply.as_bytes())?;
            stdout.write_all(b"\n")?;
            stdout.flush()?;
        }
    }
    Ok(())
}
