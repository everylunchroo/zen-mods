# zen-mods

Local mods for [Zen Browser](https://zen-browser.app) on Windows:

- **zen-mcp** — an MCP server (Rust) that lets an AI agent drive your running Zen: tabs, groups,
  folders, workspaces, page clicks and typing, screenshots, and the browser interface itself.
- **Fluid Motion** — animations for tabs, groups, the sidebar, buttons, menus and the address bar.
- **New tab page** — "new tab" opens a URL (Google by default) instead of Zen's floating address bar.
- **Assistant shortcuts** — two small unofficial extensions, "Claude for Zen" and "ChatGPT for Zen":
  a toolbar button, right-click "Ask about selection / link / page", an address-bar keyword
  (`claude`, `gpt`) and a shortcut (Alt+Shift+C, Alt+Shift+G). They open the assistant's own site
  with the prompt filled in. They do not control the browser; zen-mcp does that.
- **Extensions panel** — a toolbar button (Alt+Shift+E) that lists every extension with a filter,
  an on/off switch, pin to toolbar, settings, details and removal, and installs unsigned local
  extensions from a folder, `.xpi` or `.zip` that stay installed across restarts.
- **Chrome mode** — horizontal top tab strip with curved active tabs, Tab Search (`Ctrl+Shift+A`),
  Google Chrome icon & branding, Chrome-style omnibox with Tune + Bookmark Star, Downloads,
  Profile avatar, and vertical 3-dot menu.
- **Memory Saver** — caps Gecko RAM caches, disables per-process translation workers and idle
  prelaunched processes, and automatically unloads idle background tabs after 5 minutes.

```text
MCP client ⇄ zen-mcp.exe (stdio) ⇄ HTTP on 127.0.0.1 ⇄ bridge inside Zen ⇄ page actor in each tab
```

## Install

Needs Zen 1.25 or later and, to build the MCP server, a Rust toolchain.

```powershell
cargo build --release --manifest-path mcp\Cargo.toml
.\scripts\install.ps1
```

Restart Zen. Then register the server with your MCP client, for example in Claude Code:

```powershell
claude mcp add zen -s user -- C:\dev\zen-mods\bin\zen-mcp.exe
```

Other clients take the same command:

```powershell
codex mcp add zen -- C:\dev\zen-mods\bin\zen-mcp.exe
```

For Claude Desktop, add `"zen": { "command": "C:\\dev\\zen-mods\\bin\\zen-mcp.exe" }` under
`mcpServers` in `%APPDATA%\Claude\claude_desktop_config.json`.

`.\scripts\install.ps1 -Uninstall` removes everything from the Zen folder. Run the install script
again after a Zen update if the mods stop loading, and after any edit in this repository.

## What gets installed

| File in the Zen folder | Purpose |
| --- | --- |
| `defaults\pref\zen-mods-prefs.js` | Tells Zen to run the loader at startup (Firefox AutoConfig) |
| `zen-mods-config.js` | Loader: maps `resource://zenmods/` and starts `Boot.sys.mjs` |
| `zenmods\*.sys.mjs` | Bridge, commands, page actor, motion |
| `zenmods\animations\chrome.css` | Fluid Motion stylesheet |
| `zenmods\hub.css` | Extensions panel stylesheet |
| `zenmods\extensions\<name>\` | The assistant shortcut extensions |

The extensions are unsigned, so the loader installs them as temporary add-ons at every start, the
way `about:debugging` does. Zen's signature check stays on for every other add-on. Each extension
asks for the `contextMenus` permission only and has a fixed id, so its settings survive restarts.

## Settings (`about:config`)

| Preference | Default | Effect |
| --- | --- | --- |
| `zenmods.bridge.enabled` | `true` | Start the control bridge. Needs a restart. |
| `zenmods.newtab.url` | `https://www.google.com/` | Page for new tabs. Empty restores Zen's behaviour. |
| `zenmods.animations.enabled` | `true` | Load Fluid Motion. |
| `zenmods.extensions.enabled` | `true` | Load local extensions at startup. Needs a restart. |
| `zenmods.extensions.hub.enabled` | `true` | Add the Extensions toolbar button and panel. Needs a restart. |
| `zenmods.chrome.enabled` | `true` | Enable Google Chrome top tabs, visuals, branding, and Tab Search. |
| `zenmods.chrome.rename-title` | `true` | Replace the "Zen Browser" window title suffix with "Google Chrome". |
| `zenmods.memory.enabled` | `true` | Cap Gecko RAM caches/processes and auto-unload idle background tabs. |
| `zenmods.memory.unload-after-min` | `5` | Minutes of inactivity before unloading a background tab (`0` disables). |
| `mod.fluidmotion.no-page-fade` | unset | Turn off the fade when switching tabs. |
| `mod.fluidmotion.no-popups` | unset | Turn off menu and panel animations. |

Fluid Motion follows the system "reduce motion" setting. The tab-switch fade steps aside when the
Transparent Zen mod runs its own.

## Local extensions

"Add folder…" and "Add file…" in the Extensions panel install an extension that Mozilla has not
signed. The list is kept in `zenmods-extensions.json` in the Zen profile and every entry is
installed again at each start. An extension you turned off stays off.

A folder is loaded in place, so "Reload" picks up your edits. A folder written for Chrome (no
`browser_specific_settings.gecko.id`, or a background service worker with no script list) is
copied to `zenmods-extensions\` in the profile with a patched manifest: a fixed id, so its storage
survives restarts, and `background.scripts`. Chrome-only APIs such as `sidePanel` and `debugger`
still do not exist in Zen.

A local extension gets every permission its manifest asks for, with no review by anyone. Add only
code you trust.

## MCP tools

| Area | Tools |
| --- | --- |
| Tabs | `list_tabs` `open_tab` `close_tabs` `activate_tab` `move_tab` `rename_tab` `pin_tab` `navigate` `duplicate_tab` `unload_tabs` `mute_tab` |
| Groups and folders | `list_groups` `create_group` `update_group` `remove_group` |
| Workspaces | `list_workspaces` `switch_workspace` |
| Page | `snapshot` `page_text` `click` `type_text` `press_key` `scroll` `upload_file` `eval_page` `screenshot` |
| Extensions | `list_extensions` `set_extension` `add_local_extension` `reload_extension` `remove_extension` `update_extensions` `open_extension_options` |
| Browser interface | `ui_state` `ui_set` `ui_query` `ui_click` `ui_eval` `ui_screenshot` |
| Preferences | `get_pref` `set_pref` |

Page tools work on background tabs and on a minimised window. `snapshot` returns element
references (`e1`, `e2`, …) that `click` and `type_text` accept.

`upload_file` puts local files into a file input, hidden ones and ones inside shadow DOM included,
and fires the `input` and `change` events a site waits for. Any file the Zen process can read can
be handed to any page this way, so treat access to the bridge like access to your files.

## Security

The bridge listens on `127.0.0.1` only, on a random port, and requires a random token on every
request. Port and token are written to `zenmods-bridge.json` in the Zen profile folder and removed
when Zen closes. Requests that carry an `Origin` header are refused, so web pages cannot call it.

Anything that can read your Zen profile folder can read that file and then control the browser,
including running privileged code through `ui_eval`. That is the same set of programs that can
already read the profile's cookies. Set `zenmods.bridge.enabled` to `false` to turn the bridge off.

The loader uses Firefox AutoConfig with its sandbox turned off, which is what lets it run
privileged code. Only files inside the Zen install folder are loaded.

## Development

```powershell
cargo test --manifest-path mcp\Cargo.toml
node --test bridge\tests\local-manifest.test.mjs
```

`ZEN_MCP_ENDPOINT` points zen-mcp at a specific `zenmods-bridge.json`, for example the one of a
test profile started with `zen.exe -no-remote -profile <folder>`. Without it, the newest file
under `%APPDATA%\zen\Profiles\` is used.

The MCP server is Rust. The parts that run inside Zen are JavaScript and CSS, because that is the
only code Zen can load.
