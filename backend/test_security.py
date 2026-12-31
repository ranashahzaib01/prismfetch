"""
Security tests. No internet needed.

    pip install httpx
    python -m unittest test_security
"""

import os
import secrets
import socket
import struct
import threading
import unittest
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import ThreadingTCPServer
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


class LocalTCPServer(ThreadingTCPServer):
    """Like HTTPServer, minus its slow reverse-DNS lookup."""

    daemon_threads = True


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
        """`hops` are redirect targets; after the last one the page answers."""
        probes = [main.Probe(location=hop) for hop in hops] + [main.Probe(content_type="text/html")]
        with patch.object(main, "_probe", side_effect=probes), patch.object(
            main, "_is_public_ip", side_effect=lambda h: not h.startswith(("10.", "127.", "169.254."))
        ):
            return main.resolve_media_url(url)

    def test_short_links_resolve(self):
        self.assertEqual(self.resolve([VIDEO]).platform["id"], "youtube")
        other = self.resolve(["https://example.com/post"])
        self.assertEqual((other.platform["id"], other.platform["name"]), ("web", "example.com"))

    def test_every_hop_is_checked(self):
        for target in (
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/",
            "http://localhost:8000/",
            "http://printer.local/",
            "file:///etc/passwd",
            "ftp://example.com/a.mp4",
            "javascript:alert(1)",
        ):
            self.assertEqual(status_of(self.resolve, [target]), 400, target)
            self.assertEqual(status_of(self.resolve, ["https://bit.ly/a", target]), 400, target)

    def test_redirects_end(self):
        endless = [f"https://t.co/{n}" for n in range(20)]
        self.assertEqual(status_of(self.resolve, endless), 422)

    def test_image_redirect_is_checked(self):
        handler = main._CheckedRedirect()
        for target in ("http://127.0.0.1/", "http://169.254.169.254/", "file:///etc/passwd", "ftp://8.8.8.8/"):
            request = main.Request("https://8.8.8.8/a.jpg")
            code = status_of(handler.redirect_request, request, None, 302, "", {}, target)
            self.assertEqual(code, 400, target)


class ConnectionGuardTests(unittest.TestCase):
    """The URL check is made to pass, so only the connect-time guard is left."""

    def setUp(self):
        self.server = LocalTCPServer(("127.0.0.1", 0), LocalServer)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/a.jpg"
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
                main._fetch_image(self.url, Path(folder), "a")
            self.assertIn(main.BLOCKED_MESSAGE, str(caught.exception))
            self.assertEqual(status_of(main._probe, self.url), 400)
        self.assertEqual(LocalServer.hits, 0)

    def test_guard_is_scoped(self):
        socket.create_connection(("127.0.0.1", self.server.server_address[1])).close()

    def test_addresses(self):
        for bad in ("127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0",
                    "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "224.0.0.1"):
            self.assertFalse(main._is_public_address(bad), bad)
        for good in ("8.8.8.8", "2606:4700:4700::1111", "::ffff:8.8.8.8"):
            self.assertTrue(main._is_public_address(good), good)


def png(width, height):
    return b"\x89PNG\r\n\x1a\n" + struct.pack(">I4sII", 13, b"IHDR", width, height) + bytes(64)


class HostileSiteTests(unittest.TestCase):
    """
    A "public" server at 127.0.0.2 tries to steer us to a private one at
    127.0.0.1. Only 127.0.0.2 is treated as public. (macOS needs a loopback
    alias for 127.0.0.2; Windows and Linux work as they are.)
    """

    def setUp(self):
        self.private = LocalTCPServer(("127.0.0.1", 0), LocalServer)
        inside = f"http://127.0.0.1:{self.private.server_address[1]}"
        self.inside = inside
        html, hls = "text/html", "application/vnd.apple.mpegurl"
        self.pages = pages = {
            "/photo.png": ("image/png", png(800, 600)),
            "/icon.png": ("image/png", png(32, 32)),
            "/clip.mp4": ("video/mp4", b"video bytes"),
            "/fake.jpg": (html, b"<title>not a photo</title>"),
            "/post": (html, b'<title>T</title><meta property="og:title" content="A &amp; B">'
                            b'<meta property="og:image" content="/photo.png">'
                            b'<meta name="twitter:image" content="/photo.png">'
                            b'<meta property="og:image" content="/icon.png">'),
            "/video-post": (html, b'<meta property="og:video" content="/clip.mp4">'
                                  b'<meta property="og:image" content="/photo.png">'),
            "/poster-only": (html, b'<meta property="og:type" content="video.other">'
                                   b'<meta property="og:image" content="/photo.png">'),
            "/text": (html, b"<title>Just words</title>"),
            "/evil-image": (html, f'<meta property="og:image" content="{inside}/a.png">'.encode()),
            "/evil-video": (html, f'<meta property="og:video" content="{inside}/a.mp4">'
                                  f'<video src="{inside}/b.mp4"></video>'.encode()),
            "/evil-hop": (html, b'<meta property="og:image" content="/to-private">'),
            "/evil.m3u8": (hls, f"#EXTM3U\n#EXT-X-TARGETDURATION:9\n#EXTINF:9,\n{inside}/s.ts\n#EXT-X-ENDLIST\n".encode()),
        }

        class PublicSite(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                if self.path == "/to-private":
                    self.send_response(302)
                    self.send_header("Location", inside + "/")
                    self.end_headers()
                    return
                kind, body = pages.get(self.path, (html, b""))
                self.send_response(200 if self.path in pages else 404)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_HEAD = do_GET  # noqa: N815

            def log_message(self, *_args):
                pass

        public = LocalTCPServer(("127.0.0.2", 0), PublicSite)
        self.base = f"http://127.0.0.2:{public.server_address[1]}"
        for server in (self.private, public):
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
        patcher = patch.object(main, "_is_public_address", side_effect=lambda a: a == "127.0.0.2")
        patcher.start()
        self.addCleanup(patcher.stop)
        LocalServer.hits = 0

    def load(self, path):
        resolved = main.resolve_media_url(self.base + path)
        return main.build_media_item(main.load_media(resolved), resolved.url, resolved.platform)

    def test_tiers_find_media(self):
        photo = self.load("/photo.png")
        self.assertEqual([(p["width"], p["format"]) for p in photo["photos"]], [(800, "PNG")])
        self.assertEqual(self.load("/clip.mp4")["formats"][0]["id"], "direct")
        post = self.load("/post")
        self.assertEqual((post["title"], len(post["photos"])), ("A & B", 1))
        self.assertEqual(self.load("/video-post")["type"], "video")

    def test_nothing_to_download(self):
        for path in ("/text", "/missing", "/fake.jpg", "/poster-only"):
            self.assertEqual(status_of(self.load, path), 422, path)

    def test_nothing_reaches_the_private_server(self):
        for path in ("/to-private", "/evil-image", "/evil-hop"):
            self.assertIn(status_of(self.load, path), (400, 422), path)
        # yt-dlp may list this one without opening it; downloading must fail.
        status_of(self.load, "/evil-video")
        with TemporaryDirectory() as folder, self.assertRaises(Exception):
            main._download_media(self.base + "/evil-video", "best", folder)
        self.assertEqual(LocalServer.hits, 0)

    def test_hls_segments_are_guarded(self):
        with TemporaryDirectory() as folder, self.assertRaises(Exception):
            main._download_media(self.base + "/evil.m3u8", "best", folder)
        self.assertEqual(LocalServer.hits, 0)

    def test_ytdlp_redirect_and_threads(self):
        with main.guarded_network(), yt_dlp.YoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
            self.assertEqual(ydl.urlopen(self.base + "/clip.mp4").read(), b"video bytes")
            with self.assertRaisesRegex(Exception, main.BLOCKED_MESSAGE):
                ydl.urlopen(self.base + "/to-private")
            errors = []

            def reach():
                try:
                    socket.create_connection(("127.0.0.1", self.private.server_address[1])).close()
                except OSError as error:
                    errors.append(error)

            thread = threading.Thread(target=reach)
            thread.start()
            thread.join()
        self.assertEqual(len(errors), 1)
        self.assertEqual(LocalServer.hits, 0)

    def test_downloads(self):
        client = TestClient(main.app)
        client.post("/api/login", json={"password": PASSWORD})

        def get(path, **params):
            return client.get("/api/download", params={"url": self.base + path, **params})

        image = get("/post", type="image")
        self.assertEqual(image.headers["content-type"], "image/png")
        self.assertIn("A%20%26%20B%20-%201.png", image.headers["content-disposition"])
        self.assertEqual(get("/post", type="zip").headers["content-type"], "application/zip")
        row = self.load("/video-post")["formats"][0]["id"]
        no_ytdlp = patch.object(main, "_extract_info", side_effect=main.HTTPException(422, "Unsupported"))
        with no_ytdlp:  # so that Tier 3 has to find it
            self.assertEqual(self.load("/video-post")["formats"][0]["id"], "direct")
            tier3 = get("/video-post", format_id="direct")
            cover = get("/video-post", type="cover")
        self.assertEqual(cover.headers["content-type"], "image/png")
        for video in (get("/clip.mp4", format_id="direct"), tier3, get("/video-post", format_id=row)):
            self.assertEqual(video.content, b"video bytes")
            self.assertEqual(video.headers["content-type"], "video/mp4")
            self.assertIn("attachment", video.headers["content-disposition"])
        with patch.object(main, "MAX_FILE_SIZE_BYTES", 5):
            self.assertEqual(get("/clip.mp4", format_id="direct").status_code, 413)
        self.assertEqual(get("/to-private", format_id="direct").status_code, 400)


class ExtractorTests(unittest.TestCase):
    def test_stock_advice_is_not_a_bot_check(self):
        advice = "; please report this issue on  https://x . Confirm you are on the latest version"
        self.assertEqual(main._classify_media_error("Unable to extract video" + advice).status_code, 422)
        self.assertEqual(main._classify_media_error("Sign in to confirm you're not a bot").status_code, 429)

    def test_short_link_extractors_are_off(self):
        with yt_dlp.YoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
            names = {ie.IE_NAME.lower() for ie in ydl._ies.values()}
        self.assertFalse(names & main._SHORT_LINK_EXTRACTORS)
        self.assertLessEqual({"generic", "youtube", "linkedin", "reddit"}, names)

    def test_external_programs_cannot_fetch(self):
        for protocol in ("m3u8", "rtmp", "websocket_frag"):
            self.assertIs(main.PROTOCOL_MAP[protocol].real_download, main._refuse_external_download)


if __name__ == "__main__":
    unittest.main()
