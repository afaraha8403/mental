import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const log = process.env.MENTAL_SOCKET_LOG;

function trap(label) {
  return () => {
    if (log) appendFileSync(log, `${label}\n`);
    throw new Error(`socket guard: ${label}`);
  };
}

function patch(obj, name, label) {
  if (obj && typeof obj[name] === "function") obj[name] = trap(label);
}

const net = require("node:net");
const tls = require("node:tls");
const http = require("node:http");
const https = require("node:https");
const dgram = require("node:dgram");

patch(net, "connect", "net.connect");
patch(net, "createConnection", "net.createConnection");
patch(net.Socket.prototype, "connect", "net.Socket.connect");
patch(tls, "connect", "tls.connect");
patch(http, "request", "http.request");
patch(http, "get", "http.get");
patch(https, "request", "https.request");
patch(https, "get", "https.get");
patch(dgram, "createSocket", "dgram.createSocket");
patch(globalThis, "fetch", "fetch");
if (typeof globalThis.WebSocket === "function") globalThis.WebSocket = trap("WebSocket");
