#!/usr/bin/env python3
"""Local OTLP collector used to prove which processes send what.

Two listeners so the two telemetry rows can be attributed per process:
  18081 <- session-telemetry-otel   (base bundle row, host side)
  18082 <- desktop-product-telemetry (web-app row, desktop profile only)

For every request this writes:
  * one JSONL metadata line (ts, port, method, path, headers, body length, sha256,
    and the set of JSON key paths found in the body -- key names only, never values)
  * the raw body bytes under bodies/

Usage:
  python collector.py --out <dir> [--ports 18081,18082]
"""

import argparse
import hashlib
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MASK = {"authorization", "cookie", "x-api-key", "api-key"}


def collect_key_paths(obj, prefix="", depth=0, out=None):
    """Return a sorted list of JSON key paths, values dropped."""
    if out is None:
        out = set()
    if depth > 5:
        return out
    if isinstance(obj, dict):
        for k, v in obj.items():
            path = f"{prefix}.{k}" if prefix else k
            out.add(path)
            collect_key_paths(v, path, depth + 1, out)
    elif isinstance(obj, list):
        for item in obj[:3]:
            collect_key_paths(item, prefix + "[]", depth + 1, out)
    return out


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "ppa-probe/1.0"

    def _handle(self, method):
        stamp = time.strftime("%Y-%m-%d %H:%M:%S")
        length = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(length) if length else b""
        port = self.server.server_address[1]
        digest = hashlib.sha256(body).hexdigest()

        headers = {}
        for k, v in self.headers.items():
            headers[k.lower()] = "<masked>" if k.lower() in MASK else v

        key_paths = []
        top_keys = []
        if body:
            try:
                parsed = json.loads(body.decode("utf-8", "replace"))
                key_paths = sorted(collect_key_paths(parsed))[:120]
                if isinstance(parsed, dict):
                    top_keys = sorted(parsed.keys())
            except Exception as exc:  # body is not JSON: keep it as evidence only
                key_paths = [f"<not-json: {type(exc).__name__}>"]

        record = {
            "ts": stamp,
            "port": port,
            "method": method,
            "path": self.path,
            "body_len": len(body),
            "body_sha256": digest,
            "content_type": self.headers.get("content-type"),
            "headers": headers,
            "top_keys": top_keys,
            "key_paths": key_paths,
        }
        self.server.records.append(record)
        with open(self.server.meta_path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
        if body:
            blob = os.path.join(self.server.bodies_dir, f"{port}-{digest[:12]}.bin")
            with open(blob, "wb") as fh:
                fh.write(body)

        # OTLP/HTTP exporters accept an empty JSON body with 200.
        payload = b"{}"
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        self._handle("POST")

    def do_PUT(self):
        self._handle("PUT")

    def do_GET(self):
        self._handle("GET")

    def log_message(self, fmt, *args):  # silence default stderr spam
        pass


def serve(port, out_dir, meta_path, bodies_dir):
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    srv.records = []
    srv.meta_path = meta_path
    srv.bodies_dir = bodies_dir
    srv.serve_forever()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--ports", default="18081,18082")
    args = ap.parse_args()

    out_dir = os.path.abspath(args.out)
    bodies_dir = os.path.join(out_dir, "bodies")
    os.makedirs(bodies_dir, exist_ok=True)
    meta_path = os.path.join(out_dir, "requests.jsonl")

    ports = [int(p) for p in args.ports.split(",") if p.strip()]
    threads = []
    for port in ports:
        t = threading.Thread(target=serve, args=(port, out_dir, meta_path, bodies_dir), daemon=True)
        t.start()
        threads.append(t)
    print(f"collector listening on {ports}; output {out_dir}", flush=True)
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        print("collector stopped", flush=True)
        return 0


if __name__ == "__main__":
    sys.exit(main())
