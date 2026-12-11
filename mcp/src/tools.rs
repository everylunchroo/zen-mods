//! The MCP tool catalogue. Each tool maps one-to-one onto a bridge command.

use serde_json::{json, Map, Value};

/// One MCP tool and the bridge command that implements it.
pub struct Tool {
    pub name: &'static str,
    pub method: &'static str,
    pub description: &'static str,
    /// JSON Schema `properties` object.
    pub properties: Value,
    pub required: &'static [&'static str],
}

impl Tool {
    /// The tool as MCP `tools/list` describes it.
    pub fn describe(&self) -> Value {
        json!({
            "name": self.name,
            "description": self.description,
            "inputSchema": {
                "type": "object",
                "properties": self.properties,
                "required": self.required,
            },
        })
    }
}

fn tool(
    name: &'static str,
    method: &'static str,
    description: &'static str,
    properties: Value,
    required: &'static [&'static str],
) -> Tool {
    let properties = if properties.is_null() { Value::Object(Map::new()) } else { properties };
    Tool { name, method, description, properties, required }
}

const TAB: &str = "Tab id from list_tabs. Omit for the active tab.";
const TAB_IDS: &str = "Tab ids from list_tabs.";
const REF: &str = "Element ref from snapshot, for example e7.";
const SELECTOR: &str = "CSS selector, used when no ref is given.";

fn tab_ids() -> Value {
    json!({ "type": "array", "items": { "type": "integer" }, "description": TAB_IDS })
}

fn tab_tools() -> Vec<Tool> {
    vec![
        tool("list_tabs", "tabs.list", "List every tab in Zen: id, title, url, active, pinned, essential, unloaded, workspace and group.", Value::Null, &[]),
        tool("open_tab", "tabs.open", "Open a new tab and wait for it to load.", json!({
            "url": { "type": "string" },
            "background": { "type": "boolean", "description": "Open without switching to it." },
            "pinned": { "type": "boolean" },
            "workspace": { "type": "string", "description": "Workspace id or name." },
            "wait": { "type": "boolean", "description": "Wait for the page load. Default true." },
        }), &[]),
        tool("close_tabs", "tabs.close", "Close tabs.", json!({ "ids": tab_ids() }), &["ids"]),
        tool("activate_tab", "tabs.activate", "Switch to a tab, changing workspace if needed.", json!({ "id": { "type": "integer" } }), &["id"]),
        tool("move_tab", "tabs.move", "Move a tab to a position and/or another workspace.", json!({
            "id": { "type": "integer" },
            "index": { "type": "integer", "description": "New zero-based position." },
            "workspace": { "type": "string", "description": "Workspace id or name." },
        }), &["id"]),
        tool("rename_tab", "tabs.rename", "Give a tab a custom title. Omit title to restore the page title.", json!({
            "id": { "type": "integer" },
            "title": { "type": "string" },
        }), &["id"]),
        tool("pin_tab", "tabs.pin", "Pin or unpin a tab, or add it to or remove it from Essentials.", json!({
            "id": { "type": "integer" },
            "pinned": { "type": "boolean", "description": "Default true." },
            "essential": { "type": "boolean" },
        }), &["id"]),
        tool("navigate", "tabs.navigate", "Load a URL in a tab, or go back, forward or reload. Waits for the load.", json!({
            "id": { "type": "integer", "description": TAB },
            "url": { "type": "string" },
            "action": { "type": "string", "enum": ["back", "forward", "reload"] },
            "wait": { "type": "boolean" },
        }), &[]),
        tool("duplicate_tab", "tabs.duplicate", "Duplicate a tab.", json!({ "id": { "type": "integer" } }), &["id"]),
        tool("unload_tabs", "tabs.unload", "Unload tabs from memory without closing them.", json!({ "ids": tab_ids() }), &["ids"]),
        tool("mute_tab", "tabs.mute", "Mute or unmute a tab.", json!({
            "id": { "type": "integer" },
            "muted": { "type": "boolean", "description": "Default true." },
        }), &["id"]),
    ]
}

fn group_tools() -> Vec<Tool> {
    vec![
        tool("list_groups", "groups.list", "List tab groups and Zen folders with their tabs.", Value::Null, &[]),
        tool("create_group", "groups.create", "Group tabs. folder=true makes a Zen folder, which pins the tabs.", json!({
            "ids": tab_ids(),
            "label": { "type": "string" },
            "color": { "type": "string", "enum": ["blue", "purple", "cyan", "orange", "yellow", "pink", "green", "gray", "red"] },
            "folder": { "type": "boolean" },
        }), &["ids"]),
        tool("update_group", "groups.update", "Rename, recolour, collapse or expand a group, or add and remove tabs.", json!({
            "id": { "type": "string" },
            "label": { "type": "string" },
            "color": { "type": "string" },
            "collapsed": { "type": "boolean" },
            "addIds": tab_ids(),
            "removeIds": tab_ids(),
        }), &["id"]),
        tool("remove_group", "groups.remove", "Ungroup a group. closeTabs=true also closes its tabs.", json!({
            "id": { "type": "string" },
            "closeTabs": { "type": "boolean" },
        }), &["id"]),
        tool("list_workspaces", "workspaces.list", "List Zen workspaces (spaces).", Value::Null, &[]),
        tool("switch_workspace", "workspaces.switch", "Switch to a workspace by id or name.", json!({ "id": { "type": "string" } }), &["id"]),
    ]
}

fn page_tools() -> Vec<Tool> {
    vec![
        tool("snapshot", "page.snapshot", "List the interactive elements of a page with refs for click and type_text. Prefer this to screenshot.", json!({
            "tab": { "type": "integer", "description": TAB },
            "viewportOnly": { "type": "boolean", "description": "Only elements on screen. Default true." },
        }), &[]),
        tool("page_text", "page.text", "Read the visible text of a page or of one element.", json!({
            "tab": { "type": "integer", "description": TAB },
            "selector": { "type": "string" },
            "limit": { "type": "integer", "description": "Maximum characters. Default 20000." },
        }), &[]),
        tool("click", "page.click", "Click an element by ref, selector, or viewport coordinates.", json!({
            "tab": { "type": "integer", "description": TAB },
            "ref": { "type": "string", "description": REF },
            "selector": { "type": "string", "description": SELECTOR },
            "x": { "type": "number" },
            "y": { "type": "number" },
            "button": { "type": "integer", "description": "0 left, 1 middle, 2 right." },
            "double": { "type": "boolean" },
        }), &[]),
        tool("type_text", "page.type", "Type text into an element, or into the focused element, as trusted key presses. Newlines press Enter. Works when Zen is in the background and in canvas editors such as Google Docs.", json!({
            "tab": { "type": "integer", "description": TAB },
            "ref": { "type": "string", "description": REF },
            "selector": { "type": "string", "description": SELECTOR },
            "text": { "type": "string" },
            "clear": { "type": "boolean", "description": "Replace the current value." },
            "submit": { "type": "boolean", "description": "Press Enter afterwards." },
        }), &["text"]),
        tool("press_key", "page.press", "Press a key in the focused element of a page, for example Enter, Escape, ArrowDown or a. Trusted input: works when Zen is in the background and in canvas editors such as Google Docs.", json!({
            "tab": { "type": "integer", "description": TAB },
            "key": { "type": "string" },
            "modifiers": { "type": "array", "items": { "type": "string", "enum": ["ctrl", "shift", "alt", "meta"] } },
            "repeat": { "type": "integer", "description": "Press it this many times, 1 to 200. Default 1." },
        }), &["key"]),
        tool("scroll", "page.scroll", "Scroll the page by pixels, to top or bottom, or to an element.", json!({
            "tab": { "type": "integer", "description": TAB },
            "ref": { "type": "string", "description": REF },
            "selector": { "type": "string", "description": SELECTOR },
            "dx": { "type": "number" },
            "dy": { "type": "number" },
            "to": { "type": "string", "enum": ["top", "bottom"] },
        }), &[]),
        tool("upload_file", "page.upload", "Put local files into a file input, as if picked in the file dialog. Targets the page's first file input when no ref or selector is given.", json!({
            "tab": { "type": "integer", "description": TAB },
            "ref": { "type": "string", "description": REF },
            "selector": { "type": "string", "description": SELECTOR },
            "paths": { "type": "array", "items": { "type": "string" }, "description": "Absolute paths of files on this computer." },
        }), &["paths"]),
        tool("eval_page", "page.eval", "Run JavaScript in the page as the body of an async function. Use return to send back a JSON value.", json!({
            "tab": { "type": "integer", "description": TAB },
            "code": { "type": "string" },
        }), &["code"]),
        tool("screenshot", "page.screenshot", "Screenshot a page.", json!({
            "tab": { "type": "integer", "description": TAB },
            "fullPage": { "type": "boolean" },
            "maxWidth": { "type": "integer", "description": "Scale down to this width. Default 1280." },
            "format": { "type": "string", "enum": ["jpeg", "png"] },
        }), &[]),
    ]
}

fn ui_tools() -> Vec<Tool> {
    vec![
        tool("ui_state", "ui.state", "Read Zen's window state: sidebar, compact mode, size, version.", Value::Null, &[]),
        tool("ui_set", "ui.set", "Expand or collapse the sidebar, or turn compact mode on or off.", json!({
            "sidebarExpanded": { "type": "boolean" },
            "compactMode": { "type": "boolean" },
        }), &[]),
        tool("ui_query", "ui.query", "Find elements of Zen's own interface by CSS selector.", json!({ "selector": { "type": "string" } }), &["selector"]),
        tool("ui_click", "ui.click", "Click an element of Zen's own interface by CSS selector.", json!({ "selector": { "type": "string" } }), &["selector"]),
        tool("ui_eval", "ui.eval", "Run privileged JavaScript in the browser window as the body of an async function. In scope: window, document, gBrowser, Services. Full control of Zen; use with care.", json!({ "code": { "type": "string" } }), &["code"]),
        tool("ui_screenshot", "ui.screenshot", "Screenshot the whole Zen window, interface included.", json!({ "maxWidth": { "type": "integer" } }), &[]),
        tool("get_pref", "prefs.get", "Read an about:config preference.", json!({ "name": { "type": "string" } }), &["name"]),
        tool("set_pref", "prefs.set", "Set an about:config preference. null resets it.", json!({
            "name": { "type": "string" },
            "value": { "type": ["boolean", "integer", "string", "null"] },
        }), &["name", "value"]),
    ]
}

const EXTENSION_ID: &str = "Extension id from list_extensions.";

fn extension_tools() -> Vec<Tool> {
    vec![
        tool("list_extensions", "extensions.list", "List Zen's extensions: id, name, version, enabled, pinned, local, permissions. Also lists local extensions that failed to load.", Value::Null, &[]),
        tool("set_extension", "extensions.set", "Turn an extension on or off, pin it to or unpin it from the toolbar, or allow it in private windows.", json!({
            "id": { "type": "string", "description": EXTENSION_ID },
            "enabled": { "type": "boolean" },
            "pinned": { "type": "boolean" },
            "privateBrowsing": { "type": "boolean" },
        }), &["id"]),
        tool("add_local_extension", "extensions.add", "Install an unsigned extension from this computer and keep it across restarts. It runs with every permission its manifest asks for, so add only code the user trusts. Chrome extensions get a fixed id and a background script list in a patched copy.", json!({
            "path": { "type": "string", "description": "Absolute path of a folder with a manifest.json, or of an .xpi or .zip file." },
        }), &["path"]),
        tool("reload_extension", "extensions.reload", "Restart an extension. A local one is read again from its folder first.", json!({
            "id": { "type": "string", "description": EXTENSION_ID },
        }), &["id"]),
        tool("remove_extension", "extensions.remove", "Uninstall an extension. Its settings and data are deleted. Give path instead of id to forget a local extension that failed to load.", json!({
            "id": { "type": "string", "description": EXTENSION_ID },
            "path": { "type": "string" },
        }), &[]),
        tool("update_extensions", "extensions.update", "Check every store extension for a newer version and install what is found.", Value::Null, &[]),
        tool("open_extension_options", "extensions.options", "Open an extension's settings page.", json!({
            "id": { "type": "string", "description": EXTENSION_ID },
        }), &["id"]),
    ]
}

/// Every tool, in the order clients see them.
pub fn all() -> Vec<Tool> {
    let mut tools = tab_tools();
    tools.extend(group_tools());
    tools.extend(page_tools());
    tools.extend(extension_tools());
    tools.extend(ui_tools());
    tools
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn names_are_unique() {
        let tools = all();
        let names: HashSet<_> = tools.iter().map(|tool| tool.name).collect();
        assert_eq!(names.len(), tools.len());
    }

    #[test]
    fn required_parameters_are_declared() {
        for tool in all() {
            let described = tool.describe();
            let properties = described["inputSchema"]["properties"].as_object().expect(tool.name);
            for name in tool.required {
                assert!(properties.contains_key(*name), "{}: {name}", tool.name);
            }
            assert!(!tool.description.is_empty(), "{}", tool.name);
        }
    }
}
