//! Finds the running Zen bridge and sends commands to it.

use crate::http;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const ENDPOINT_ENV: &str = "ZEN_MCP_ENDPOINT";
const ENDPOINT_FILE: &str = "zenmods-bridge.json";
const NOT_RUNNING: &str =
    "Zen is not running, or the zen-mods bridge is not installed. Start Zen and try again.";

/// Anything that can run a bridge command. Lets tests replace the real browser.
pub trait Bridge {
    fn call(&self, method: &str, params: &Value) -> Result<Value, String>;
}

/// Where the bridge listens, as written by Zen into the profile folder.
#[derive(Debug, PartialEq)]
pub struct Endpoint {
    pub port: u16,
    pub token: String,
}

impl Endpoint {
    /// Reads and validates an endpoint file.
    pub fn parse(text: &str) -> Result<Self, String> {
        let value: Value = serde_json::from_str(text).map_err(|error| format!("bad endpoint file: {error}"))?;
        let port = value["port"].as_u64().and_then(|port| u16::try_from(port).ok()).filter(|port| *port != 0);
        let token = value["token"].as_str().filter(|token| !token.is_empty());
        match (port, token) {
            (Some(port), Some(token)) => Ok(Self { port, token: token.to_owned() }),
            _ => Err("endpoint file has no valid port or token".to_owned()),
        }
    }
}

/// Folders that hold Zen profiles on this operating system.
fn profile_roots() -> Vec<PathBuf> {
    let home = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let mut roots = Vec::new();
    if let Some(appdata) = home("APPDATA") {
        roots.push(appdata.join("zen").join("Profiles"));
    }
    if let Some(user) = home("HOME") {
        roots.push(user.join("Library/Application Support/zen/Profiles"));
        roots.push(user.join(".zen"));
    }
    roots
}

fn modified(path: &Path) -> SystemTime {
    fs::metadata(path).and_then(|meta| meta.modified()).unwrap_or(SystemTime::UNIX_EPOCH)
}

/// Endpoint files to try, newest first. The environment variable, when set, is the only candidate.
fn candidates() -> Vec<PathBuf> {
    if let Some(path) = std::env::var_os(ENDPOINT_ENV) {
        return vec![PathBuf::from(path)];
    }
    let mut files: Vec<PathBuf> = profile_roots()
        .iter()
        .filter_map(|root| fs::read_dir(root).ok())
        .flat_map(|entries| entries.flatten())
        .map(|entry| entry.path().join(ENDPOINT_FILE))
        .filter(|path| path.is_file())
        .collect();
    files.sort_by_key(|path| std::cmp::Reverse(modified(path)));
    files
}

/// Talks to the bridge of the most recently started Zen.
pub struct HttpBridge;

impl HttpBridge {
    fn endpoints() -> Vec<Endpoint> {
        candidates()
            .iter()
            .filter_map(|path| fs::read_to_string(path).ok())
            .filter_map(|text| Endpoint::parse(&text).ok())
            .collect()
    }
}

impl Bridge for HttpBridge {
    fn call(&self, method: &str, params: &Value) -> Result<Value, String> {
        let body = json!({ "method": method, "params": params }).to_string();
        let mut last_error = NOT_RUNNING.to_owned();
        for endpoint in Self::endpoints() {
            match http::post_json(endpoint.port, &endpoint.token, &body) {
                Ok(response) => return decode(response),
                Err(error) => last_error = format!("{NOT_RUNNING} ({error})"),
            }
        }
        Err(last_error)
    }
}

/// Turns a bridge HTTP response into the command result or its error message.
pub fn decode(response: http::Response) -> Result<Value, String> {
    if response.status == 403 {
        return Err("Zen refused the request: the bridge token is out of date. Restart Zen.".to_owned());
    }
    let mut value: Value = serde_json::from_slice(&response.body)
        .map_err(|error| format!("Zen sent an unreadable reply (HTTP {}): {error}", response.status))?;
    if let Some(message) = value["error"].as_str() {
        return Err(message.to_owned());
    }
    Ok(value["result"].take())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_endpoint() {
        let endpoint = Endpoint::parse(r#"{"port": 51234, "token": "abc", "pid": 1}"#).unwrap();
        assert_eq!(endpoint, Endpoint { port: 51234, token: "abc".to_owned() });
    }

    #[test]
    fn rejects_bad_endpoints() {
        for text in ["", "{}", r#"{"port":0,"token":"a"}"#, r#"{"port":70000,"token":"a"}"#, r#"{"port":1,"token":""}"#] {
            assert!(Endpoint::parse(text).is_err(), "{text}");
        }
    }

    #[test]
    fn decodes_result_and_error() {
        let ok = http::Response { status: 200, body: br#"{"result":{"tabs":[]}}"#.to_vec() };
        assert_eq!(decode(ok).unwrap(), json!({ "tabs": [] }));
        let failed = http::Response { status: 200, body: br#"{"error":"no tab with id 9"}"#.to_vec() };
        assert_eq!(decode(failed).unwrap_err(), "no tab with id 9");
    }

    #[test]
    fn explains_forbidden_and_garbage() {
        let forbidden = http::Response { status: 403, body: br#"{"error":"forbidden"}"#.to_vec() };
        assert!(decode(forbidden).unwrap_err().contains("token"));
        let garbage = http::Response { status: 500, body: b"<html>".to_vec() };
        assert!(decode(garbage).unwrap_err().contains("HTTP 500"));
    }
}
