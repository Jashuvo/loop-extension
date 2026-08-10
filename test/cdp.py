"""Minimal Chrome DevTools Protocol client over websockets."""
import json, subprocess, time, urllib.request

import websocket  # pip install websocket-client

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"


class Browser:
    """Launches Chrome and talks CDP to the browser target over websocket."""

    def __init__(self, args, port):
        self.port = port
        self.proc = subprocess.Popen(
            [CHROME, f"--remote-debugging-port={port}", "--remote-allow-origins=*"] + args,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        deadline = time.time() + 25
        url = None
        while time.time() < deadline and url is None:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version") as f:
                    url = json.load(f)["webSocketDebuggerUrl"]
            except Exception:
                time.sleep(0.3)
        if not url:
            raise RuntimeError("Chrome never opened its debugging endpoint")
        self.t = WsTarget(url)

    def send(self, method, params=None, timeout=30):
        return self.t.send(method, params, timeout)

    def kill(self):
        try:
            self.proc.terminate()
            self.proc.wait(timeout=5)
        except Exception:
            self.proc.kill()


class WsTarget:
    """Websocket connection to a page / service-worker target."""

    def __init__(self, ws_url):
        self.ws = websocket.create_connection(ws_url, timeout=30, suppress_origin=True)
        self._id = 0
        self.events = []

    def send(self, method, params=None, timeout=30):
        self._id += 1
        mid = self._id
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        deadline = time.time() + timeout
        while time.time() < deadline:
            self.ws.settimeout(max(0.1, deadline - time.time()))
            msg = json.loads(self.ws.recv())
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})
            self.events.append(msg)
        raise TimeoutError(method)

    def evaluate(self, expr, await_promise=True):
        r = self.send("Runtime.evaluate", {
            "expression": expr,
            "awaitPromise": await_promise,
            "returnByValue": True,
            "userGesture": True,
        })
        if "exceptionDetails" in r:
            det = r["exceptionDetails"]
            desc = det.get("exception", {}).get("description") or det.get("text")
            raise RuntimeError(desc)
        return r["result"].get("value")

    def drain(self, seconds=0.3):
        end = time.time() + seconds
        while time.time() < end:
            try:
                self.ws.settimeout(max(0.05, end - time.time()))
                self.events.append(json.loads(self.ws.recv()))
            except Exception:
                break

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass


def targets(port):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list") as f:
        return json.load(f)


def find_target(port, predicate, timeout=15):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            for t in targets(port):
                if predicate(t):
                    return t
        except Exception:
            pass
        time.sleep(0.3)
    return None
