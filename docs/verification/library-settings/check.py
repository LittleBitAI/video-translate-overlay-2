"""Audit the tracked Library and Settings results against the reviewed checkout."""
import hashlib
import json
from pathlib import Path
import subprocess
import unittest
import xml.etree.ElementTree as ET


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
FOLDER = HERE.relative_to(ROOT).as_posix()
SOURCE_PATHS = (
    ".", f":(exclude){FOLDER}", ":(exclude).wiki/corpus.json", ":(exclude).wiki/graph.json",
)
SHOTS = {
    f"{size}-{mode}.png"
    for size in ("1280x720", "1920x1080", "384x854")
    for mode in ("recommendations", "settings-empty", "settings-saved")
} | {
    "384x854-grade.png", "384x854-settings-empty-bottom-0.png",
    "384x854-settings-saved-bottom-24.png", "768x760-recommendations.png", "768x760-grade.png",
}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, encoding="utf8").strip()


class LayoutEvidence(unittest.TestCase):
    def test_only_evidence_and_generated_wiki_indexes_are_exempt(self):
        included = set(git("ls-files", "--", *SOURCE_PATHS).splitlines())
        for path in git("ls-files").splitlines():
            exempt = path.startswith(FOLDER + "/") or path in {".wiki/corpus.json", ".wiki/graph.json"}
            self.assertEqual(path in included, not exempt, path)

    def test_review_can_read_all_required_outputs_at_the_tested_sources(self):
        required = SHOTS | {"receipt.json", "offline.json", "ui.xml", "ui.log", "build.log"}
        tracked = git("ls-tree", "-r", "--name-only", "HEAD", "--", FOLDER).splitlines()
        self.assertFalse({f"{FOLDER}/{name}" for name in required}.difference(tracked))
        self.assertEqual(git("diff", "--name-only", "HEAD", "--", FOLDER), "")
        run = json.loads((HERE / "receipt.json").read_bytes())
        offline = json.loads((HERE / "offline.json").read_bytes())
        head = run["head"]
        self.assertRegex(head, r"^[a-f0-9]{40}$")
        self.assertEqual(git("diff", "--name-only", head, "HEAD", "--", *SOURCE_PATHS), "")
        for revision in (run["core_head"], run["screen_head"], offline["head"]):
            self.assertEqual(revision, head)
        self.assertEqual(run["inputs"], git("ls-tree", "HEAD", "src", "src-tauri", "tests", "scripts",
                                             "Cargo.lock", "package-lock.json"))
        self.assertEqual(run["environment"]["node"], offline["node"])
        for asset in run["assets"]:
            self.assertIn(Path(asset).name, offline["assets"])
        self.assertEqual([step["output"] for step in offline["runs"]], ["ui.log", "build.log"])
        for step in offline["runs"]:
            self.assertEqual(step["exit"], 0)
            self.check_digest(step["output"], step["sha256"])
        self.check_digest("ui.xml", offline["junit"])
        suites = ET.parse(HERE / "ui.xml")
        self.assertEqual(len(suites.findall("testsuite")), 7)
        self.assertEqual(len(suites.findall(".//testcase")), 163)
        for tag in ("failure", "error", "skipped"):
            self.assertFalse(suites.findall(".//" + tag))
        self.assertEqual(len(run["requests"]), 32)
        self.assertEqual(len(run["assertions"]), 436)
        for row in run["requests"] + run["assertions"]:
            self.assertEqual(row["observed"], row["expected"], row)
        captures = {c["file"]: c for s in run["sessions"] for c in s["captures"]}
        self.assertEqual(len(captures), 66)
        for name in sorted(SHOTS):
            with self.subTest(file=name):
                capture = captures[name]
                self.check_digest(name, capture["sha256"])
                width, height = capture["viewport"]
                self.assertTrue(name.startswith(f"{width}x{height}-"))
                self.assertEqual(capture["overflow"], 0)
                self.assertGreaterEqual(capture["shortestControl"], 44)
                if width >= 1280 and "settings" in name:
                    self.assertLessEqual(capture["scrollHeight"], height)
                if width >= 768 and "settings" not in name:
                    boxes = capture["boxes"]
                    edge = min(boxes[".lib-toolbar"]["x"], boxes[".lib-content"]["x"])
                    for selector in (".library-rail", ".rail-brand", ".playlist-rail"):
                        self.assertLessEqual(boxes[selector]["x"] + boxes[selector]["width"], edge)
        print(f"Verified {head} against {git('rev-parse', 'HEAD')} with {len(SHOTS)} tracked screenshots")

    def check_digest(self, name, expected):
        self.assertEqual(hashlib.sha256((HERE / name).read_bytes()).hexdigest(), expected, name)


if __name__ == "__main__":
    unittest.main()
