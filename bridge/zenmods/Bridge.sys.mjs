/**
 * Local control bridge for zen-mcp.
 *
 * Listens on 127.0.0.1 on a random port. Every request must carry the random token that is written,
 * with the port, to <profile>/zenmods-bridge.json. Requests from web pages are refused: they cannot
 * know the token, and any request with an Origin header or a foreign Host header is rejected first.
 *
 *   POST /rpc   body {"method": "tabs.list", "params": {...}}   ->  {"result": ...} | {"error": "..."}
 */

import { COMMANDS } from "resource://zenmods/Commands.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  NetUtil: "resource://gre/modules/NetUtil.sys.mjs",
});

const ENDPOINT_FILE = "zenmods-bridge.json";
const LOOPBACK = "127.0.0.1";
const MAX_BODY_BYTES = 4 * 1024 * 1024;

let server = null;
let token = "";

/** Two random version-4 UUIDs: 244 random bits. */
function newToken() {
  const part = () => Services.uuid.generateUUID().toString().replace(/[{}-]/g, "");
  return part() + part();
}

/** JSON with every non-ASCII character escaped, so one character is one byte on the wire. */
function asciiJson(value) {
  return JSON.stringify(value).replace(
    /[\u0080-￿]/g,
    char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0")
  );
}

function header(request, name) {
  return request.hasHeader(name) ? request.getHeader(name) : "";
}

function isAuthorized(request, port) {
  if (request.method !== "POST" || header(request, "origin")) {
    return false;
  }
  if (header(request, "host") !== `${LOOPBACK}:${port}`) {
    return false;
  }
  return header(request, "authorization") === `Bearer ${token}`;
}

function readBody(request) {
  const stream = request.bodyInputStream;
  const size = stream.available();
  if (size > MAX_BODY_BYTES) {
    throw new Error("request body too large");
  }
  return size ? lazy.NetUtil.readInputStreamToString(stream, size, { charset: "UTF-8" }) : "{}";
}

async function dispatch(request) {
  const { method, params } = JSON.parse(readBody(request));
  const command = COMMANDS[method];
  if (typeof command !== "function") {
    throw new Error(`unknown method: ${method}`);
  }
  return command(params ?? {});
}

function reply(request, response, status, payload) {
  response.setStatusLine(request.httpVersion, status, status === 200 ? "OK" : "Error");
  response.setHeader("Content-Type", "application/json", false);
  response.setHeader("Cache-Control", "no-store", false);
  response.write(asciiJson(payload));
}

function handle(request, response) {
  const port = server.identity.primaryPort;
  if (!isAuthorized(request, port)) {
    reply(request, response, 403, { error: "forbidden" });
    return;
  }
  response.processAsync();
  dispatch(request)
    .then(
      result => reply(request, response, 200, { result: result ?? null }),
      error => {
        console.error("[zen-mods] command failed", error);
        reply(request, response, 200, { error: String(error?.message ?? error) });
      }
    )
    .finally(() => response.finish());
}

async function writeEndpoint(port) {
  const path = PathUtils.join(PathUtils.profileDir, ENDPOINT_FILE);
  await IOUtils.writeJSON(path, {
    port,
    token,
    pid: Services.appinfo.processID,
    profile: PathUtils.profileDir,
    version: Services.appinfo.version,
  });
}

export function startBridge() {
  if (server) {
    return;
  }
  const httpd = ChromeUtils.importESModule("chrome://remote/content/server/httpd.sys.mjs");
  const HttpServer = httpd.HttpServer ?? httpd.nsHttpServer;
  token = newToken();
  server = new HttpServer();
  server.registerPathHandler("/rpc", handle);
  server._start(-1, LOOPBACK);
  // The server only registers "localhost" as its own name; clients connect by address.
  server.identity.add("http", LOOPBACK, server.identity.primaryPort);
  writeEndpoint(server.identity.primaryPort).catch(error =>
    console.error("[zen-mods] could not write the endpoint file", error)
  );
  Services.obs.addObserver(function onQuit() {
    Services.obs.removeObserver(onQuit, "quit-application");
    IOUtils.remove(PathUtils.join(PathUtils.profileDir, ENDPOINT_FILE), { ignoreAbsent: true });
    server.stop(() => {});
  }, "quit-application");
}
