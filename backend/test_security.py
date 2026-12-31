"""
Security tests. No internet needed.

    pip install httpx
    python -m unittest test_security
"""

import os
import secrets
import socket
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

os.environ["APP_PASSWORD"] = PASSWORD = secrets.token_urlsafe(16)
# Set (even if empty) so a developer's backend/.env cannot change the result.
os.environ["ALLOW_NO_PASSWORD"] = ""

import yt_dlp  # noqa: E402
from fastapi import HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402

VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


def status_of(call, *args):
    try:
        call(*args)
    except HTTPException as error:
        return error.status_code
    return 200


class LocalServer(BaseHTTPRequestHandler):
    hits = 0

    def do_GET(self):  # noqa: N802
        LocalServer.hits += 1
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"internal secret")

    def log_message(self, *_args):
        pass


class PasswordTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)

    def test_only_health_is_open(self):
        health = self.client.get("/api/health").json()
        self.assertTrue(health["password_required"])
        self.assertFalse(health["authenticated"])
        for path in ("/api/download", "/api/nope", "/api/extract", "/api/health/", "//api/extract"):
            self.assertEqual(self.client.get(path).status_code, 401, path)
        self.assertEqual(self.client.post("/api/extract", json={"url": VIDEO}).status_code, 401)

    def test_login(self):
        self.assertEqual(self.client.post("/api/login", json={"password": "x"}).status_code, 401)
        reply = self.client.post("/api/login", json={"password": PASSWORD})
        self.assertEqual(reply.status_code, 204)
        self.assertIn("HttpOnly", reply.headers["set-cookie"])
        self.assertNotIn(PASSWORD, reply.headers["set-cookie"])
        self.assertTrue(self.client.get("/api/health").json()["authenticated"])
        self.assertEqual(self.client.get("/api/download").status_code, 422)

    def test_forged_and_expired_cookies(self):
        old = "1000000000"
        for value in ("", "x", "9999999999.bad", "9999999999.é", f"{old}.{main._sign_session(old)}"):
            self.assertFalse(main.is_authenticated({main.SESSION_COOKIE: value}), value)

    def test_missing_password_refuses(self):
        with patch.object(main, "APP_PASSWORD", ""):
            self.assertEqual(self.client.get("/api/download").status_code, 503)
            self.assertEqual(self.client.post("/api/login", json={"password": "x"}).status_code, 503)
            self.assertEqual(self.client.get("/api/health").status_code, 200)


class RedirectTests(unittest.TestCase):
    def resolve(self, hops, url="https://t.co/abc"):
        with patch.object(main, "_next_hop", side_effect=hops), patch.object(
            main, "_is_public_ip", side_effect=lambda h: not h.startswith(("10.", "127.", "169.254."))
        ):
            return main.resolve_media_url(url)

    def test_short_link_to_supported_post(self):
        self.assertEqual(self.resolve([VIDEO])[1]["id"], "youtube")

    def test_short_link_elsewhere_is_blocked(self):
        for target, code in (
            ("https://example.com/video.mp4", 422),
            ("https://youtube.com.evil.example/", 422),
            ("http://169.254.169.254/latest/meta-data/", 400),
            ("http://localhost:8000/", 400),
            ("file:///etc/passwd", 400),
        ):
            self.assertEqual(status_of(self.resolve, [target]), code, target)

    def test_second_hop_is_checked_and_loops_end(self):
        self.assertEqual(status_of(self.resolve, ["https://pin.it/a", "https://example.com/"]), 422)
        self.assertEqual(status_of(self.resolve, ["https://t.co/a"] * 20), 422)

    def test_image_redirect_is_checked(self):
        handler = main._CheckedRedirect()
        for target in ("http://127.0.0.1/", "http://169.254.169.254/", "file:///etc/passwd", "ftp://8.8.8.8/"):
            request = main.Request("https://8.8.8.8/a.jpg")
            code = status_of(handler.redirect_request, request, None, 302, "", {}, target)
            self.assertEqual(code, 400, target)


class ConnectionGuardTests(unittest.TestCase):
    """The URL check is made to pass, so only the connect-time guard is left."""

    def setUp(self):
        self.server = HTTPServer(("127.0.0.1", 0), LocalServer)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}/a.jpg"
        LocalServer.hits = 0

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def test_ytdlp_cannot_reach_loopback(self):
        with main.guarded_network(), yt_dlp.YoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
            with self.assertRaises(Exception) as caught:
                ydl.urlopen(self.url)
        self.assertIn(main.BLOCKED_MESSAGE, str(caught.exception))
        self.assertEqual(LocalServer.hits, 0)

    def test_image_and_hop_cannot_reach_loopback(self):
        with patch.object(main, "_is_public_ip", return_value=True), TemporaryDirectory() as folder:
            with self.assertRaises(Exception) as caught:
                main._fetch_image(self.url, Path(folder) / "a.jpg")
            self.assertIn(main.BLOCKED_MESSAGE, str(caught.exception))
            self.assertEqual(status_of(main._next_hop, self.url), 400)
        self.assertEqual(LocalServer.hits, 0)

    def test_guard_is_scoped(self):
        socket.create_connection(("127.0.0.1", self.server.server_port)).close()

    def test_addresses(self):
        for bad in ("127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
                    "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "224.0.0.1"):
            self.assertFalse(main._is_public_address(bad), bad)
        for good in ("8.8.8.8", "2606:4700:4700::1111", "::ffff:8.8.8.8"):
            self.assertTrue(main._is_public_address(good), good)


class RealRedirectTests(unittest.TestCase):
    """
    A "public" server at 127.0.0.2 really redirects to a private one at
    127.0.0.1. Only 127.0.0.2 is treated as public. (macOS needs a loopback
    alias for 127.0.0.2; Windows and Linux work as they are.)
    """

    def setUp(self):
        self.private = HTTPServer(("127.0.0.1", 0), LocalServer)
        target = f"http://127.0.0.1:{self.private.server_port}/"

        class Redirector(LocalServer):
            def do_GET(self):  # noqa: N802
                if self.path == "/ok":
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b"fine")
                    return
                self.send_response(302)
                self.send_header("Location", "/ok" if self.path == "/public" else target)
                self.end_headers()

        self.public = HTTPServer(("127.0.0.2", 0), Redirector)
        self.base = f"http://127.0.0.2:{self.public.server_port}"
        for server in (self.private, self.public):
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
        patcher = patch.object(main, "_is_public_address", side_effect=lambda a: a == "127.0.0.2")
        patcher.start()
        self.addCleanup(patcher.stop)
        LocalServer.hits = 0

    def test_ytdlp(self):
        with main.guarded_network(), yt_dlp.YoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
            self.assertEqual(ydl.urlopen(self.base + "/public").read(), b"fine")
            with self.assertRaisesRegex(Exception, main.BLOCKED_MESSAGE):
                ydl.urlopen(self.base + "/private")
        self.assertEqual(LocalServer.hits, 0)

    def test_image(self):
        with TemporaryDirectory() as folder:
            image = Path(folder) / "a.jpg"
            main._fetch_image(self.base + "/public", image)
            self.assertEqual(image.read_bytes(), b"fine")
            self.assertEqual(status_of(main._fetch_image, self.base + "/private", image), 400)
        self.assertEqual(LocalServer.hits, 0)


class ExtractorTests(unittest.TestCase):
    def test_generic_is_off(self):
        with yt_dlp.YoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
            names = {ie.IE_NAME.lower() for ie in ydl._ies.values()}
        self.assertEqual(names, {ie.IE_NAME.lower() for ie in main._platform_extractors()})
        self.assertNotIn("generic", names)
        self.assertNotIn("twitter:shortener", names)
        self.assertIn("youtube", names)
        self.assertEqual(status_of(main._extract_info, "https://example.com/"), 422)


if __name__ == "__main__":
    unittest.main()
