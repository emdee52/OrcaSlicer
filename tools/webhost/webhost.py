#!/usr/bin/env python3
"""LAN front end for OrcaSlicer's MCP server.

Serves the web client, holds the MCP bearer token, and proxies tool calls to the running
app. Nothing here knows about slicing: the browser drives the real OrcaSlicer through its
own MCP server, so the app stays the only owner of the project state.

    python tools/webhost/webhost.py --listen 0.0.0.0:6868 --allow 192.168.0.0/16

The app must be running with --mcp (Preferences > AI features also turns it on). The MCP
URL and token come from <datadir>/mcp/server.json.
"""

import argparse
import http.cookies
import ipaddress
import json
import os
import re
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"
DEFAULT_DATADIR = Path(os.environ.get("APPDATA") or Path.home()) / "OrcaSlicer"

MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".json": "application/json",
        ".png": "image/png", ".gcode": "text/plain; charset=utf-8",
        ".3mf": "application/octet-stream", ".stl": "model/stl", ".obj": "text/plain; charset=utf-8"}

ICON_NAME = re.compile(r"^(param_|custom-gcode_)[A-Za-z0-9_-]+$")

SAFE_NAME = re.compile(r"[^A-Za-z0-9._ -]+")


class Config:
    def __init__(self, args):
        host, _, port = args.listen.rpartition(":")
        self.host = host or "0.0.0.0"
        self.port = int(port or 6868)
        self.datadir = Path(args.datadir).expanduser() if args.datadir else DEFAULT_DATADIR
        self.work = Path(args.work).expanduser() if args.work else self.datadir / "webhost"
        self.uploads = self.work / "uploads"
        self.exports = self.work / "exports"
        self.max_upload = args.max_upload_mb * 1024 * 1024
        self.resources = Path(args.resources).expanduser() if args.resources \
            else Path(__file__).resolve().parents[2] / "resources"
        self.allow = [ipaddress.ip_network(c.strip(), strict=False)
                      for c in (args.allow or "").split(",") if c.strip()]
        for d in (self.uploads, self.exports):
            d.mkdir(parents=True, exist_ok=True)
        self.token = args.token or self._load_token()

    def _load_token(self):
        f = self.work / "token"
        if f.exists():
            t = f.read_text().strip()
            if len(t) >= 16:
                return t
        t = secrets.token_urlsafe(24)
        f.write_text(t + "\n")
        try:
            os.chmod(f, 0o600)
        except OSError:
            pass
        return t

    def allowed(self, ip):
        addr = ipaddress.ip_address(ip)
        if addr.is_loopback:
            return True
        if not self.allow:
            return addr.is_private
        return any(addr in net for net in self.allow)

    def mcp(self):
        """(url, token) of the running MCP endpoint, or None."""
        try:
            info = json.loads((self.datadir / "mcp" / "server.json").read_text())
            tokf = self.datadir / "mcp" / "token"
            token = tokf.read_text().strip() if tokf.exists() else info.get("token", "")
            return info["url"], token
        except (OSError, ValueError, KeyError):
            return None


def mcp_call(cfg, name, arguments, timeout=180):
    endpoint = cfg.mcp()
    if endpoint is None:
        raise RuntimeError("OrcaSlicer is not running with --mcp "
                           "(no <datadir>/mcp/server.json)")
    url, token = endpoint
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                       "params": {"name": name, "arguments": arguments or {}}}).encode()
    req = urllib.request.Request(url, data=body, method="POST",
                                 headers={"Content-Type": "application/json",
                                          "Authorization": "Bearer " + token})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            payload = json.loads(resp.read())
    except urllib.error.HTTPError as e:
        raise RuntimeError("MCP HTTP %s: %s" % (e.code, e.read()[:300].decode("utf-8", "replace")))
    if "error" in payload:
        raise RuntimeError(payload["error"].get("message", "MCP error"))
    content = payload.get("result", {}).get("content") or []
    text = content[0].get("text", "") if content else ""
    try:
        value = json.loads(text)
    except ValueError:
        value = text
    if isinstance(value, str) and value.startswith("Error:"):
        raise RuntimeError(value)
    if isinstance(value, dict) and value.get("status") == "blocked_by_dialog":
        # A dialog needs an answer; the client shows it and answers with /api/dialog.
        return value
    return value


class Handler(BaseHTTPRequestHandler):
    server_version = "orca-webhost/0.1"
    cfg = None

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

    # -- plumbing ---------------------------------------------------------
    def _cookie_token(self):
        raw = self.headers.get("Cookie")
        if not raw:
            return None
        try:
            jar = http.cookies.SimpleCookie(raw)
        except http.cookies.CookieError:
            return None
        morsel = jar.get("orcaweb")
        return morsel.value if morsel else None

    def _authed(self):
        token = (self._cookie_token()
                 or self.headers.get("Authorization", "").removeprefix("Bearer ").strip())
        return bool(token) and secrets.compare_digest(token, self.cfg.token)

    def _send(self, code, body=b"", ctype="application/json", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, code, obj, extra=None):
        self._send(code, json.dumps(obj).encode(), "application/json", extra)

    def _guard(self):
        if not self.cfg.allowed(self.client_address[0]):
            self._json(403, {"error": "address not allowed: %s" % self.client_address[0]})
            return False
        if not self._authed():
            if self.path.startswith("/api/"):
                self._json(401, {"error": "login required"})
            else:
                self._send(302, b"", "text/plain", {"Location": "/login"})
            return False
        return True

    def _body(self, limit):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0 or n > limit:
            return None
        return self.rfile.read(n)

    # -- routes -----------------------------------------------------------
    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/login":
            return self._login_page()
        if path == "/style.css":
            return self._static("style.css")
        if path == "/favicon.ico":
            return self._send(204, b"", "image/x-icon")
        if not self._guard():
            return
        if path == "/":
            return self._static("index.html")
        if path.startswith("/api/file/"):
            return self._file(path[len("/api/file/"):])
        if path == "/api/info":
            return self._info()
        if path == "/group_icons.json":
            return self._static("group_icons.json")
        if path.startswith("/icons/"):
            return self._icon(path[len("/icons/"):])
        if path in ("/app.js", "/style.css"):
            return self._static(path.lstrip("/"))
        return self._json(404, {"error": "not found"})

    def do_HEAD(self):
        self.do_GET()

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/login":
            return self._login()
        if not self._guard():
            return
        if path == "/api/rpc":
            return self._rpc()
        if path == "/api/upload":
            return self._upload()
        if path == "/api/dialog":
            return self._dialog()
        return self._json(404, {"error": "not found"})

    # -- handlers ---------------------------------------------------------
    def _static(self, name):
        f = (STATIC / name).resolve()
        if STATIC not in f.parents or not f.is_file():
            return self._json(404, {"error": "not found"})
        self._send(200, f.read_bytes(), MIME.get(f.suffix, "application/octet-stream"))

    def _login_page(self):
        self._send(200, (STATIC / "login.html").read_bytes(), MIME[".html"])

    def _icon(self, name):
        """An SVG from the app's own resources/images, by the name Tab.cpp gives it."""
        if not name.endswith(".svg") or not ICON_NAME.match(name[:-4]):
            return self._json(404, {"error": "no such icon"})
        f = (self.cfg.resources / "images" / name).resolve()
        if (self.cfg.resources / "images") not in f.parents or not f.is_file():
            return self._json(404, {"error": "no such icon"})
        self.send_response(200)
        self.send_header("Content-Type", "image/svg+xml")
        self.send_header("Content-Length", str(f.stat().st_size))
        self.send_header("Cache-Control", "max-age=86400")
        self.end_headers()
        self.wfile.write(f.read_bytes())

    def _login(self):
        if not self.cfg.allowed(self.client_address[0]):
            return self._json(403, {"error": "address not allowed"})
        body = self._body(4096) or b""
        token = ""
        for part in body.decode("utf-8", "replace").split("&"):
            k, _, v = part.partition("=")
            if k == "token":
                token = urllib.parse.unquote_plus(v)
        if not secrets.compare_digest(token, self.cfg.token):
            return self._send(401, b"wrong token", "text/plain")
        cookie = "orcaweb=%s; Path=/; Max-Age=31536000; SameSite=Strict; HttpOnly" % self.cfg.token
        self._send(303, b"", "text/plain", {"Location": "/", "Set-Cookie": cookie})

    def _info(self):
        try:
            state = mcp_call(self.cfg, "app_state", {})
        except RuntimeError as e:
            return self._json(503, {"error": str(e)})
        self._json(200, {"version": state.get("version"), "ready": state.get("ready"),
                         "presets": state.get("presets"), "objects": state.get("objects"),
                         "tab": state.get("tab"), "slicing": state.get("slicing"),
                         "window": state.get("window"), "dialogs": state.get("dialogs")})

    def _rpc(self):
        body = self._body(1 << 20)
        if body is None:
            return self._json(400, {"error": "body required"})
        try:
            req = json.loads(body)
            name = req["name"]
            args = req.get("arguments") or {}
        except (ValueError, KeyError):
            return self._json(400, {"error": "expected {name, arguments}"})
        # Exports are written by the app; keep them inside the work folder.
        if name == "project_export" and isinstance(args.get("path"), str):
            p = Path(args["path"])
            if not p.is_absolute():
                args["path"] = str(self.cfg.exports / p.name)
        if name == "window_screenshot" and isinstance(args.get("save_path"), str):
            p = Path(args["save_path"])
            if not p.is_absolute():
                args["save_path"] = str(self.cfg.exports / p.name)
        try:
            result = mcp_call(self.cfg, name, args)
        except RuntimeError as e:
            return self._json(200, {"ok": False, "error": str(e)})
        return self._json(200, {"ok": True, "result": result})

    def _dialog(self):
        body = self._body(1 << 16)
        try:
            req = json.loads(body or b"{}")
        except ValueError:
            return self._json(400, {"error": "json"})
        try:
            result = mcp_call(self.cfg, "dialog_answer", {"button": req.get("button", "OK")})
        except RuntimeError as e:
            return self._json(200, {"ok": False, "error": str(e)})
        self._json(200, {"ok": True, "result": result})

    def _upload(self):
        raw = self._body(self.cfg.max_upload)
        if raw is None:
            return self._json(413, {"error": "file too large or empty"})
        name = SAFE_NAME.sub("_", Path(urllib.parse.unquote(self.headers.get("X-Filename", "model.stl"))).name)[:120]
        if not name:
            return self._json(400, {"error": "bad filename"})
        target = self.cfg.uploads / ("%s-%s" % (secrets.token_hex(4), name))
        target.write_bytes(raw)
        self._json(200, {"path": str(target), "bytes": len(raw), "name": name})

    def _file(self, name):
        name = SAFE_NAME.sub("_", Path(name).name)
        f = (self.cfg.exports / name).resolve()
        if self.cfg.exports not in f.parents or not f.is_file():
            return self._json(404, {"error": "no such file"})
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(f.suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(f.stat().st_size))
        self.send_header("Content-Disposition", 'attachment; filename="%s"' % f.name)
        self.end_headers()
        with f.open("rb") as fh:
            while chunk := fh.read(1 << 20):
                self.wfile.write(chunk)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--listen", default="0.0.0.0:6868", help="host:port to bind (default 0.0.0.0:6868)")
    p.add_argument("--allow", default="", help="comma separated CIDRs; default: loopback and private ranges")
    p.add_argument("--token", default="", help="access token; default: generated in <work>/token")
    p.add_argument("--datadir", default="", help="OrcaSlicer data folder (default: %%APPDATA%%/OrcaSlicer)")
    p.add_argument("--work", default="", help="uploads, exports and the token (default: <datadir>/webhost)")
    p.add_argument("--resources", default="", help="OrcaSlicer resources folder (default: the checkout's resources)")
    p.add_argument("--max-upload-mb", type=int, default=512)
    args = p.parse_args(argv)

    cfg = Config(args)
    Handler.cfg = cfg
    srv = ThreadingHTTPServer((cfg.host, cfg.port), Handler)
    srv.daemon_threads = True
    print("orca webhost on http://%s:%d/  (token: %s)" % (cfg.host, cfg.port, cfg.token))
    print("uploads %s\nexports %s" % (cfg.uploads, cfg.exports))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
