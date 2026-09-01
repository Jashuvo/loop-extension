#!/usr/bin/env python3
"""Fixture server. Serves the test page and records what Chrome asked for,
so the tests can assert on request count and cache headers."""
import http.server, json, math, os, struct, threading

HERE = os.path.dirname(os.path.abspath(__file__))


def _wav(seconds=0.5, freq=520, rate=8000):
    """A real, decodable WAV, so the URL-sound path is exercised for real
    rather than against a stub the decoder would reject anyway."""
    n = int(seconds * rate)
    pcm = b"".join(struct.pack("<h", int(22000 * math.sin(2 * math.pi * freq * i / rate)))
                   for i in range(n))
    return (b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt "
            + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
            + b"data" + struct.pack("<I", len(pcm)) + pcm)


WAV = _wav()
STATE = {"hits": 0, "last_headers": {}, "hooks": [], "hook_requests": []}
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
        if self.path.startswith("/__alert.wav"):
            self._send(WAV, "audio/wav", {"Cache-Control": "no-store"})
            return
        if self.path.startswith("/__404"):
            # Every other path falls through to the fixture HTML with a 200, so
            # a genuine not-found needs its own route.
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if self.path.startswith("/__notaudio"):
            self._send("not audio at all", "text/plain", {"Cache-Control": "no-store"})
            return
        if self.path.startswith("/__reset"):
            with LOCK:
                STATE["hits"] = 0
                STATE["last_headers"] = {}
                STATE["hooks"] = []
                STATE["hook_requests"] = []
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
        """Webhook sink: records payloads so the tests can assert on them.
        `hook_requests` additionally carries the path and headers of each POST —
        needed for services (Telegram's bot-token path, ntfy's Authorization/
        X-Priority/X-Title headers) whose shape lives outside the JSON body."""
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n).decode("utf-8", "replace")
        try:
            payload = json.loads(raw)
        except ValueError:
            payload = {"raw": raw}
        with LOCK:
            STATE["hooks"].append(payload)
            STATE["hook_requests"].append({
                "path": self.path,
                "headers": {k.lower(): v for k, v in self.headers.items()},
                "body": payload,
            })
        self._send('{"ok":true}', "application/json", {"Cache-Control": "no-store"})


def serve(port=8765):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


if __name__ == "__main__":
    serve()
    threading.Event().wait()
