"""The Python client against a real local server: python -m unittest discover sdk/python/tests

@author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
"""

import base64
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "sdk" / "python"))

from texwright import Texwright, TexwrightError  # noqa: E402

COMMAND = ["node", os.environ.get("TEXWRIGHT_CLI", str(ROOT / "dist" / "cli.mjs"))]
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")


class Client(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tw = Texwright(command=COMMAND)

    @classmethod
    def tearDownClass(cls):
        cls.tw.close()

    def test_render_and_save(self):
        r = self.tw.render("# Hi\n\nText.")
        self.assertTrue(r.ok)
        self.assertEqual(r.pages, 1)
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(r.save(Path(d) / "x.pdf").read_bytes()[:5], b"%PDF-")

    def test_files(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "a.png"
            p.write_bytes(PNG)
            r = self.tw.check("![A dot](a.png) ![B dot](b.png)", files={"a.png": p, "b.png": PNG})
        self.assertEqual((r.ok, r.diagnostics), (True, []))

    def test_problems_come_back(self):
        r = self.tw.check("# Intro {#sec:intro}\n\nSee @sec:intr.")
        self.assertFalse(r.ok and not r.diagnostics)
        d = r.diagnostics[0]
        self.assertEqual((d.code, d.line), ("REF001", 3))
        self.assertEqual(d.fix.new[-9:], "sec:intro")
        with self.assertRaises(ValueError):
            r.save("never.pdf")

    def test_repair_preview_outline_template(self):
        self.assertIn("@sec:intro.", self.tw.repair("# Intro {#sec:intro}\n\nSee @sec:intr.").source)
        self.assertEqual(self.tw.preview("# One", dpi=50).images[0].png[1:4], b"PNG")
        self.assertIsNotNone(self.tw.outline("# One").outline)
        self.assertFalse(self.tw.report("# One\n\nSee @fig:none.").report["pass"])
        self.assertTrue(self.tw.template("memo").startswith("---"))

    def test_bad_requests_raise(self):
        with self.assertRaises(TexwrightError) as e:
            self.tw.render("x", to="exe")
        self.assertEqual((e.exception.code, e.exception.status), ("bad_request", 400))
        with self.assertRaises(TexwrightError) as e:
            Texwright(url="http://127.0.0.1:9", timeout=5).health()
        self.assertEqual(e.exception.code, "unreachable")

    def test_private_server_wants_its_token_and_stops(self):
        with Texwright(command=COMMAND) as tw:
            tw.health()
            url, child = tw._url, tw._child
            with self.assertRaises(TexwrightError) as e:
                Texwright(url=url).check("x")
            self.assertEqual(e.exception.status, 401)
        self.assertIsNotNone(child.poll())


if __name__ == "__main__":
    unittest.main()
