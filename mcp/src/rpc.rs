//! JSON-RPC 2.0 handling for the MCP stdio transport.

use crate::bridge::Bridge;
use crate::tools::{self, Tool};
use serde_json::{json, Value};

const PROTOCOL_VERSION: &str = "2025-06-18";
const PARSE_ERROR: i64 = -32700;
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;

/// Answers MCP requests using a tool catalogue and a bridge.
pub struct Server<B: Bridge> {
    bridge: B,
    tools: Vec<Tool>,
}

fn failure(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn success(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn text(content: String, is_error: bool) -> Value {
    json!({ "content": [{ "type": "text", "text": content }], "isError": is_error })
}

/// Shapes a bridge result as MCP content. Screenshots become image content.
fn content(mut result: Value) -> Value {
    let image = result.get("image").and_then(Value::as_str).map(str::to_owned);
    let mime = result.get("mimeType").and_then(Value::as_str).map(str::to_owned);
    match (image, mime) {
        (Some(data), Some(mime_type)) => {
            if let Some(object) = result.as_object_mut() {
                object.remove("image");
            }
            json!({
                "content": [
                    { "type": "image", "data": data, "mimeType": mime_type },
                    { "type": "text", "text": result.to_string() },
                ],
                "isError": false,
            })
        }
        _ => text(result.to_string(), false),
    }
}

impl<B: Bridge> Server<B> {
    pub fn new(bridge: B) -> Self {
        Self { bridge, tools: tools::all() }
    }

    /// Handles one line from the client. Returns the reply line, or None for notifications.
    pub fn handle_line(&self, line: &str) -> Option<String> {
        let message: Value = match serde_json::from_str(line) {
            Ok(message) => message,
            Err(_) => return Some(failure(Value::Null, PARSE_ERROR, "invalid JSON").to_string()),
        };
        let method = message.get("method").and_then(Value::as_str);
        let id = message.get("id").cloned();
        match (method, id) {
            (Some(method), Some(id)) => Some(self.request(method, &message["params"], id).to_string()),
            (Some(_), None) => None,
            (None, Some(id)) if message.get("result").is_none() && message.get("error").is_none() => {
                Some(failure(id, INVALID_REQUEST, "missing method").to_string())
            }
            _ => None,
        }
    }

    fn request(&self, method: &str, params: &Value, id: Value) -> Value {
        match method {
            "initialize" => success(id, self.initialize(params)),
            "ping" => success(id, json!({})),
            "tools/list" => {
                let tools: Vec<Value> = self.tools.iter().map(Tool::describe).collect();
                success(id, json!({ "tools": tools }))
            }
            "tools/call" => match self.call_tool(params) {
                Ok(result) => success(id, result),
                Err(message) => failure(id, INVALID_PARAMS, &message),
            },
            _ => failure(id, METHOD_NOT_FOUND, &format!("unknown method: {method}")),
        }
    }

    fn initialize(&self, params: &Value) -> Value {
        let version = params["protocolVersion"].as_str().unwrap_or(PROTOCOL_VERSION);
        json!({
            "protocolVersion": version,
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "zen-mcp", "version": env!("CARGO_PKG_VERSION") },
            "instructions": "Controls the user's running Zen Browser. Call list_tabs for tab ids and snapshot for element refs before acting.",
        })
    }

    /// Runs a tool. Unknown tools are protocol errors; bridge failures are tool results with isError.
    fn call_tool(&self, params: &Value) -> Result<Value, String> {
        let name = params["name"].as_str().ok_or("tools/call needs a tool name")?;
        let tool = self.tools.iter().find(|tool| tool.name == name).ok_or(format!("unknown tool: {name}"))?;
        let arguments = match &params["arguments"] {
            Value::Null => json!({}),
            Value::Object(_) => params["arguments"].clone(),
            _ => return Err("arguments must be an object".to_owned()),
        };
        Ok(match self.bridge.call(tool.method, &arguments) {
            Ok(result) => content(result),
            Err(message) => text(message, true),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// Records calls and returns a fixed reply.
    struct FakeBridge {
        reply: Result<Value, String>,
        calls: RefCell<Vec<(String, Value)>>,
    }

    impl FakeBridge {
        fn new(reply: Result<Value, String>) -> Self {
            Self { reply, calls: RefCell::new(Vec::new()) }
        }
    }

    impl Bridge for &FakeBridge {
        fn call(&self, method: &str, params: &Value) -> Result<Value, String> {
            self.calls.borrow_mut().push((method.to_owned(), params.clone()));
            self.reply.clone()
        }
    }

    fn ask(bridge: &FakeBridge, line: &str) -> Value {
        let reply = Server::new(bridge).handle_line(line).expect("a reply");
        serde_json::from_str(&reply).unwrap()
    }

    #[test]
    fn initialize_echoes_protocol_version() {
        let bridge = FakeBridge::new(Ok(Value::Null));
        let reply = ask(&bridge, r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}"#);
        assert_eq!(reply["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(reply["result"]["serverInfo"]["name"], "zen-mcp");
        assert_eq!(reply["id"], 1);
    }

    #[test]
    fn notifications_get_no_reply() {
        let bridge = FakeBridge::new(Ok(Value::Null));
        let server = Server::new(&bridge);
        assert!(server.handle_line(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).is_none());
        assert!(server.handle_line(r#"{"jsonrpc":"2.0","id":4,"result":{}}"#).is_none());
    }

    #[test]
    fn lists_tools() {
        let bridge = FakeBridge::new(Ok(Value::Null));
        let reply = ask(&bridge, r#"{"jsonrpc":"2.0","id":"a","method":"tools/list"}"#);
        let tools = reply["result"]["tools"].as_array().unwrap();
        assert!(tools.iter().any(|tool| tool["name"] == "list_tabs"));
        assert!(tools.iter().all(|tool| tool["inputSchema"]["type"] == "object"));
    }

    #[test]
    fn tool_call_reaches_the_bridge() {
        let bridge = FakeBridge::new(Ok(json!({ "closed": 2 })));
        let reply = ask(&bridge, r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"close_tabs","arguments":{"ids":[3,4]}}}"#);
        assert_eq!(bridge.calls.borrow()[0], ("tabs.close".to_owned(), json!({ "ids": [3, 4] })));
        assert_eq!(reply["result"]["isError"], false);
        assert_eq!(reply["result"]["content"][0]["text"], r#"{"closed":2}"#);
    }

    #[test]
    fn missing_arguments_become_an_empty_object() {
        let bridge = FakeBridge::new(Ok(json!({ "tabs": [] })));
        ask(&bridge, r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_tabs"}}"#);
        assert_eq!(bridge.calls.borrow()[0].1, json!({}));
    }

    #[test]
    fn screenshots_become_image_content() {
        let bridge = FakeBridge::new(Ok(json!({ "image": "QUJD", "mimeType": "image/jpeg", "width": 4, "height": 2 })));
        let reply = ask(&bridge, r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"screenshot"}}"#);
        let content = &reply["result"]["content"];
        assert_eq!(content[0], json!({ "type": "image", "data": "QUJD", "mimeType": "image/jpeg" }));
        assert_eq!(content[1]["text"], r#"{"height":2,"mimeType":"image/jpeg","width":4}"#);
    }

    #[test]
    fn bridge_failure_is_a_tool_error() {
        let bridge = FakeBridge::new(Err("no tab with id 9".to_owned()));
        let reply = ask(&bridge, r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"activate_tab","arguments":{"id":9}}}"#);
        assert_eq!(reply["result"]["isError"], true);
        assert_eq!(reply["result"]["content"][0]["text"], "no tab with id 9");
    }

    #[test]
    fn protocol_errors_use_json_rpc_codes() {
        let bridge = FakeBridge::new(Ok(Value::Null));
        assert_eq!(ask(&bridge, "not json")["error"]["code"], PARSE_ERROR);
        assert_eq!(ask(&bridge, r#"{"jsonrpc":"2.0","id":1,"method":"nope"}"#)["error"]["code"], METHOD_NOT_FOUND);
        assert_eq!(ask(&bridge, r#"{"jsonrpc":"2.0","id":1}"#)["error"]["code"], INVALID_REQUEST);
        let unknown = ask(&bridge, r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nope"}}"#);
        assert_eq!(unknown["error"]["code"], INVALID_PARAMS);
        let bad = ask(&bridge, r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_tabs","arguments":[1]}}"#);
        assert_eq!(bad["error"]["code"], INVALID_PARAMS);
        assert!(bridge.calls.borrow().is_empty());
    }
}
