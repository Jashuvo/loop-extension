#!/usr/bin/env python3
"""Fixture server. Serves the test page and records what Chrome asked for,
so the tests can assert on request count and cache headers."""
import http.server, json, os, threading

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = {"hits": 0, "last_headers": {}, "hooks": []}
LOCK = threading.Lock()


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _send(self, body, ctype, extra=None):
        body = body.encode() if isinstance(body, str) else body
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/__state"):
            with LOCK:
                self._send(json.dumps(STATE), "application/json",
                           {"Cache-Control": "no-store"})
            return
        if self.path.startswith("/__reset"):
            with LOCK:
                STATE["hits"] = 0
                STATE["last_headers"] = {}
                STATE["hooks"] = []
            self._send("{}", "application/json", {"Cache-Control": "no-store"})
            return

        with LOCK:
            STATE["hits"] += 1
            STATE["last_headers"] = {k.lower(): v for k, v in self.headers.items()}

        with open(os.path.join(HERE, "fixture.html"), "rb") as f:
            # A long max-age makes the difference between a normal reload and a
            # cache-bypassing one observable in the request headers.
            self._send(f.read(), "text/html; charset=utf-8",
                       {"Cache-Control": "max-age=600"})


    def do_POST(self):
        """Webhook sink: records payloads so the tests can assert on them."""
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n).decode("utf-8", "replace")
        try:
            payload = json.loads(raw)
        except ValueError:
            payload = {"raw": raw}
        with LOCK:
            STATE["hooks"].append(payload)
        self._send('{"ok":true}', "application/json", {"Cache-Control": "no-store"})


def serve(port=8765):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


if __name__ == "__main__":
    serve()
    threading.Event().wait()
