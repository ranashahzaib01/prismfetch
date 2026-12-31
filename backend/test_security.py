"""
Security tests. No internet needed.

    pip install httpx
    python -m unittest test_security
"""

import gzip
import os
import secrets
import shutil
import socket
import struct
import subprocess
import threading
import time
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
from extractor import BEST_SELECTOR  # noqa: E402

VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


#: Just enough of an MP4 to be recognised as one.
CLIP = b"\x00\x00\x00\x18ftypisom" + bytes(12)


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
        with main.guarded_network(30), main.GuardedYoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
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
            "/clip.mp4": ("video/mp4", CLIP),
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
        with main.guarded_network(30), main.GuardedYoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
            self.assertEqual(ydl.urlopen(self.base + "/clip.mp4").read(), CLIP)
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
            self.assertEqual(video.content, CLIP)
            self.assertEqual(video.headers["content-type"], "video/mp4")
            self.assertIn("attachment", video.headers["content-disposition"])
        with patch.object(main, "MAX_FILE_SIZE_BYTES", 5):
            self.assertEqual(get("/clip.mp4", format_id="direct").status_code, 413)
        self.assertEqual(get("/to-private", format_id="direct").status_code, 400)


class ResourceLimitTests(unittest.TestCase):
    """A public site that sends too much, too slowly, or lies about its files."""

    PLAYLISTS = {
        "hls": "#EXTM3U\n#EXT-X-TARGETDURATION:9\n#EXTINF:9,\nfile:{0}\n#EXT-X-ENDLIST\n",
        "concat": "ffconcat version 1.0\nfile '{0}'\n",
    }

    def setUp(self):
        self.hits = hits = []
        test = self

        class Site(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                hits.append(self.path)
                name = self.path.split("?")[0]
                try:
                    getattr(self, "serve_" + name.strip("/").replace(".", "_"))()
                except OSError:
                    pass  # the client hung up, which is the point

            def start(self, kind, **headers):
                self.send_response(200)
                self.send_header("Content-Type", kind)
                for key, value in headers.items():
                    self.send_header(key.replace("_", "-"), value)
                self.end_headers()

            def serve_endless_html(self):
                self.start("text/html")
                while True:
                    self.wfile.write(b"<p>" + bytes(65536))

            def serve_bomb_html(self):
                self.start("text/html", Content_Encoding="gzip")
                self.wfile.write(test.bomb)

            def drip(self, kind, first=b""):
                self.start(kind)
                self.wfile.write(first)
                for _ in range(200):
                    self.wfile.write(b" ")
                    time.sleep(0.05)

            def serve_drip_html(self):
                self.drip("text/html", b"<html>")

            def serve_drip_mp4(self):
                self.drip("video/mp4", CLIP)

            def serve_drip_png(self):
                self.drip("image/png", png(800, 600))

            def serve_slowheaders_html(self):
                self.wfile.write(b"HTTP/1.0 200 OK\r\nX-Slow: ")
                for _ in range(200):
                    self.wfile.write(b"a")
                    time.sleep(0.05)

            def serve_photo_png(self):
                self.start("image/png")
                self.wfile.write(png(800, 600) + bytes(1000))

            def serve_video_mp4(self):
                self.start("video/mp4", Content_Length=str(len(test.video)))
                self.wfile.write(test.video)

            def serve_fake_mp4(self):
                self.start("video/mp4")
                self.wfile.write(test.playlist.encode())

            def log_message(self, *_args):
                pass

        server = LocalTCPServer(("127.0.0.2", 0), Site)
        self.base = f"http://127.0.0.2:{server.server_address[1]}"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        patcher = patch.object(main, "_is_public_address", side_effect=lambda a: a == "127.0.0.2")
        patcher.start()
        self.addCleanup(patcher.stop)
        self.folder = TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(self.folder.cleanup)
        self.path = Path(self.folder.name)

    def limited(self, seconds, call, *args):
        """Run with a small request budget. Returns (HTTP status, seconds used)."""
        token = main._request_budget.set(main.Budget(seconds))
        started = time.monotonic()
        try:
            call(*args)
            status = 200
        except HTTPException as error:
            status = error.status_code
        except Exception as error:  # what /api/download would turn it into
            status = main._classify_media_error(str(error)).status_code
        finally:
            main._request_budget.reset(token)
        return status, time.monotonic() - started

    # 1 - pages read by yt-dlp

    def test_ytdlp_page_size(self):
        with patch.object(main, "MAX_METADATA_BYTES", 1024 * 1024):
            self.assertEqual(self.limited(20, main._extract_info, self.base + "/endless.html")[0], 413)

    def test_ytdlp_compressed_page_size(self):
        self.bomb = gzip.compress(bytes(4 * 1024 * 1024))
        self.assertLess(len(self.bomb), 10_000)
        with patch.object(main, "MAX_METADATA_BYTES", 1024 * 1024):
            self.assertEqual(self.limited(20, main._extract_info, self.base + "/bomb.html")[0], 413)

    def test_ytdlp_page_time(self):
        for page in ("/drip.html", "/slowheaders.html"):
            status, seconds = self.limited(1, main._extract_info, self.base + page)
            self.assertEqual(status, 504, page)
            self.assertLess(seconds, 4, page)

    # 2 - ZIP

    def test_zip_limit_is_for_all_photos_together(self):
        size = len(png(800, 600)) + 1000
        urls = {n: self.base + "/photo.png" for n in (1, 2, 3, 4, 5)}
        with patch.object(main, "MAX_FILE_SIZE_BYTES", size * 2 + 10):
            self.assertEqual(status_of(main._build_zip, urls, self.path / "a.zip"), 413)
        self.assertEqual(len(self.hits), 3)  # stopped at the third, not after all five

    def test_zip_fetches_repeated_photos_once(self):
        client = TestClient(main.app)
        client.post("/api/login", json={"password": PASSWORD})
        entry = {"_type": "image", "url": self.base + "/photo.png", "ext": "png"}
        with patch.object(main, "load_media", return_value={"title": "T", "entries": [entry, entry]}):
            reply = client.get("/api/download", params={
                "url": self.base + "/photo.png", "type": "zip", "indexes": "2,1,1,1,2,1,99"})
        self.assertEqual(reply.status_code, 200)
        self.assertEqual(len(self.hits), 1 + 2)  # one look at the link, then each photo once

    # 3 - ffmpeg

    def test_playlist_posing_as_video_is_refused(self):
        resolved = main.Resolved(self.base + "/fake.mp4", {}, "video")
        for kind, text in self.PLAYLISTS.items():
            self.playlist = text.format("/etc/passwd")
            with patch.object(main.subprocess, "run") as ffmpeg:
                self.assertEqual(status_of(main._download_direct, resolved, self.folder.name, 128), 422, kind)
                ffmpeg.assert_not_called()

        target = self.path / "x.mp4"
        with main.guarded_network(30), main.GuardedYoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
            info = {"url": self.base + "/fake.mp4", "id": "x", "title": "x", "ext": "mp4", "protocol": "http"}
            self.assertEqual(status_of(ydl.dl, str(target), info), 422)

    @unittest.skipUnless(shutil.which("ffmpeg"), "needs ffmpeg")
    def test_ffmpeg_itself_refuses_playlists(self):
        def ffmpeg(*args):
            command = ["ffmpeg", "-nostdin", "-y", "-loglevel", "error", *args]
            return subprocess.run(command, capture_output=True, timeout=30, cwd=self.path).returncode

        self.assertEqual(ffmpeg("-f", "lavfi", "-i", "sine=duration=1", "secret.m4a"), 0)
        self.assertTrue(main._is_media_file(self.path / "secret.m4a"))
        self.assertEqual(ffmpeg(*main.FFMPEG_INPUT_LIMITS, "-i", "secret.m4a", "ok.mp3"), 0)
        self.assertTrue(main._is_media_file(self.path / "ok.mp3"))

        (self.path / "evil.mp4").write_text(self.PLAYLISTS["concat"].format("secret.m4a"))
        # Proves the attack is real without the limits, then that they stop it.
        self.assertEqual(ffmpeg("-i", "evil.mp4", "leak.mp3"), 0)
        self.assertNotEqual(ffmpeg(*main.FFMPEG_INPUT_LIMITS, "-i", "evil.mp4", "leak2.mp3"), 0)

    def test_playlist_behind_an_id3_tag_is_refused(self):
        def tag(size):
            return b"ID3\x04\0\0" + bytes([0, 0, size >> 7, size & 0x7F]) + bytes(size)

        playlist = self.PLAYLISTS["hls"].format("secret.m4a").encode()
        song = b"\xff\xfb\x90\x64" + bytes(200)
        for data, expected in (
            (tag(300) + playlist, False),
            (tag(5) + tag(200) + playlist, False),
            (tag(300) + bytes(20) + playlist, False),
            (tag(300), False),
            (playlist, False),
            (tag(300) + song, True),
            (tag(5) + tag(200) + bytes(20) + song, True),
            (song, True),
            (CLIP, True),
            (b"\0\0\x01\xba" + bytes(60), True),  # MPEG program stream
            (bytes(20) + song, False),
        ):
            path = self.path / "a.mp3"
            path.write_bytes(data)
            self.assertEqual(main._is_media_file(path), expected, data[:12])

    @unittest.skipUnless(shutil.which("ffprobe"), "needs ffprobe")
    def test_ytdlp_ffprobe_refuses_playlists(self):
        sound, evil = self.path / "secret.m4a", self.path / "evil.mp4"
        make = ["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=1", str(sound)]
        subprocess.run(make, check=True, timeout=30)
        evil.write_text(self.PLAYLISTS["concat"].format("secret.m4a"))
        probe = ["ffprobe", "-loglevel", "error", "-show_streams", str(evil)]
        # Without the limits ffprobe does open the other file.
        self.assertIn(b"codec_name=aac", subprocess.run(probe, capture_output=True, timeout=30).stdout)

        with main.GuardedYoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
            tool = main.ytdlp_ffmpeg.FFmpegExtractAudioPP(ydl)
            self.assertEqual(tool.get_audio_codec(str(sound)), "aac")
            self.assertIsNone(tool.get_audio_codec(str(evil)))

    # Several streams in one request

    def test_size_budget_is_for_the_whole_request(self):
        """Real downloads through the API: each stream fits, together they do not."""
        client = TestClient(main.app)
        client.post("/api/login", json={"password": PASSWORD})
        size = 400_000
        self.video = CLIP + bytes(size)
        fetched = []

        def many_streams(_url, _format_id, folder):
            for number in range(8):
                with main.guarded_network(30), main.GuardedYoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
                    info = {"url": f"{self.base}/video.mp4?{number}", "id": "x", "title": "x",
                            "ext": "mp4", "protocol": "http"}
                    ydl.dl(str(Path(folder) / f"{number}.mp4"), info)
                    fetched.append(number)
            return Path(folder) / "0.mp4"

        # The allowance is 8 MB over these, so shrink it to nothing.
        real_budget = main.Budget

        def small(seconds, max_bytes=None, parent=None):
            is_request = parent is None and max_bytes is not None
            return real_budget(seconds, size * 3 if is_request else max_bytes, parent)

        with patch.object(main, "_download_media", many_streams), patch.object(main, "Budget", small):
            reply = client.get("/api/download", params={
                "url": self.base + "/photo.png", "format_id": BEST_SELECTOR})
        self.assertEqual(reply.status_code, 413, reply.text)
        self.assertEqual(fetched, [0, 1])

    def test_only_issued_format_ids_are_accepted(self):
        for silent in (False, True):
            audio = "none" if silent else "aac"
            for size in ({"width": 1920, "height": 1080}, {"width": 1080, "height": 1920}, {}):
                formats = [{"vcodec": "h264", "acodec": audio, "ext": "mp4", **size}]
                row = main.build_media_item({"formats": formats, "title": "T"}, "", {})["formats"][0]
                self.assertTrue(main.is_issued_selector(row["id"]), row["id"])

        client = TestClient(main.app)
        client.post("/api/login", json={"password": PASSWORD})
        good = "bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best"
        with patch.object(main, "_download_media") as download:
            for bad in ("all", "mergeall", "137,136", "best", good, good + ",all"):
                reply = client.get("/api/download", params={"url": self.base + "/photo.png", "format_id": bad})
                self.assertEqual(reply.status_code, 400, bad)
                # A 400 for some other reason would prove nothing.
                self.assertIn("Unknown `format_id`", reply.json()["detail"], bad)
            download.assert_not_called()

    # 4 - total deadline

    def test_dripping_downloads_are_cut_off(self):
        for call, args in (
            (main._fetch_file, (self.base + "/drip.mp4", self.path / "a.mp4")),
            (main._fetch_image, (self.base + "/drip.png", self.path, "b")),
            (main._download_media, (self.base + "/drip.mp4", "best", self.folder.name)),
        ):
            status, seconds = self.limited(1.5, call, *args)
            self.assertEqual(status, 504, call.__name__)
            self.assertLess(seconds, 5, call.__name__)

    def test_deadline_is_shared_by_the_whole_request(self):
        urls = {n: self.base + "/drip.png" for n in range(1, 6)}
        status, seconds = self.limited(1.5, main._build_zip, urls, self.path / "z.zip")
        self.assertEqual(status, 504)
        self.assertLess(seconds, 4)
        self.assertEqual(len(self.hits), 1)


class VideoFormatTests(unittest.TestCase):
    """Every offered MP4 row must match something yt-dlp can really download."""

    SD = {"format_id": "sd", "ext": "mp4", "url": "https://x/sd", "protocol": "https"}
    HD = {"format_id": "hd", "ext": "mp4", "url": "https://x/hd", "protocol": "https"}
    SOUND = {"format_id": "1a", "ext": "m4a", "url": "https://x/a", "protocol": "https",
             "vcodec": "none", "acodec": "mp4a.40.5"}
    PICTURE = {"format_id": "2v", "ext": "mp4", "url": "https://x/v", "protocol": "https",
               "width": 1280, "height": 720, "vcodec": "vp09", "acodec": "none"}

    def rows(self, formats, can_merge):
        """The MP4 labels, after checking what each row would download."""
        info = {"title": "T", "duration": 9, "formats": formats}
        item = main.build_media_item(info, "", {}, can_merge)
        videos = [row for row in item["formats"] if row["kind"] == "video"]
        self.assertEqual(bool(item["formatsNote"]), not videos)

        picked = {}
        with main.GuardedYoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
            for row in videos:
                self.assertTrue(main.is_issued_selector(row["id"]), row["id"])
                selector = row["id"]
                if not can_merge:  # what _download_media does without ffmpeg
                    selector = "/".join(b for b in selector.split("/") if "+" not in b)
                match = list(ydl.build_format_selector(selector)({
                    "formats": [dict(f) for f in formats],
                    "has_merged_format": True, "incomplete_formats": False}))
                self.assertEqual(len(match), 1, row["label"])
                picked[row["label"]] = match[0]["format_id"]
        return picked

    def test_facebook_with_ffmpeg(self):
        rows = self.rows([self.SOUND, self.SD, self.HD, self.PICTURE], True)
        self.assertEqual(rows, {"720p MP4": "2v+1a", "HD MP4": "hd", "SD MP4": "sd"})

    def test_facebook_without_ffmpeg(self):
        rows = self.rows([self.SOUND, self.SD, self.HD, self.PICTURE], False)
        self.assertEqual(rows, {"HD MP4": "hd", "SD MP4": "sd"})

    def test_facebook_reel_without_a_sound_file(self):
        for can_merge in (True, False):
            rows = self.rows([self.SD, self.HD, self.PICTURE], can_merge)
            self.assertEqual(rows, {"HD MP4": "hd", "SD MP4": "sd"})

    def test_separate_files_without_ffmpeg_are_explained(self):
        formats = [self.SOUND, self.PICTURE]
        self.assertEqual(self.rows(formats, True), {"720p MP4": "2v+1a"})
        self.assertEqual(self.rows(formats, False), {})
        item = main.build_media_item({"title": "T", "formats": formats}, "", {}, False)
        self.assertIn("ffmpeg", item["formatsNote"])


class ExtractorTests(unittest.TestCase):
    def test_stock_advice_is_not_a_bot_check(self):
        advice = "; please report this issue on  https://x . Confirm you are on the latest version"
        self.assertEqual(main._classify_media_error("Unable to extract video" + advice).status_code, 422)
        self.assertEqual(main._classify_media_error("Sign in to confirm you're not a bot").status_code, 429)

    def test_short_link_extractors_are_off(self):
        with main.GuardedYoutubeDL({**main.BASE_YDL_OPTS}) as ydl:
            names = {ie.IE_NAME.lower() for ie in ydl._ies.values()}
        self.assertFalse(names & main._SHORT_LINK_EXTRACTORS)
        self.assertLessEqual({"generic", "youtube", "linkedin", "reddit"}, names)

    def test_external_programs_cannot_fetch(self):
        for protocol in ("m3u8", "rtmp", "websocket_frag"):
            self.assertIs(main.PROTOCOL_MAP[protocol].real_download, main._refuse_external_download)


if __name__ == "__main__":
    unittest.main()
