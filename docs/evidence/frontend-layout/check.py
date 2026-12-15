"""Check the workbench evidence against a checkout with the same tested inputs."""
import hashlib
import json
from pathlib import Path
import subprocess
import unittest

HERE = Path(__file__).resolve().parent


def read(path):
    return json.loads((HERE / path).read_text(encoding="utf8"))


class WorkbenchEvidence(unittest.TestCase):
    def test_workbench_evidence_matches_reviewed_inputs(self):
        report = read("measurements.json")
        head = report["head"]
        subprocess.run(["git", "diff", "--exit-code", "--stat", head, "HEAD", "--",
                        ".", ":(exclude)docs/evidence/frontend-layout"], cwd=HERE.parents[2], check=True)
        log = (HERE / "offline.log").read_text(encoding="utf8")
        self.assertEqual(log.splitlines()[0], head)
        self.assertIn("153 passed (153)", log)
        self.assertIn("built in", log)
        for host in ("browser", "windows"):
            with self.subTest(host=host):
                run = report[host]
                self.assertEqual(head, run["core_head"])
                self.assertEqual(head, run["screen_head"])
                self.assertEqual(head, run["head"])
                self.assertTrue(run["environment"]["playwright"])
                self.assertEqual(len(run["requests"]), 32)
                self.assertTrue(run["assertions"])
                for check in run["requests"] + run["assertions"]:
                    self.assertEqual(check["observed"], check["expected"], check)
                sizes = set()
                for session in run["sessions"]:
                    for capture in session["captures"]:
                        sizes.add(tuple(capture["viewport"]))
                        self.assertEqual(capture["overflow"], 0)
                        self.assertGreaterEqual(capture["shortestControl"], 44)
                        self.check_file(host, capture["file"], capture["sha256"])
                    if "child" in session:
                        child = session["child"]
                        self.check_file(host, child["file"], child["sha256"])
                self.assertTrue({(800, 760), (1024, 760), (1280, 720), (1920, 1080), (384, 854)} <= sizes)
                flow = "library-" + host
                result = read(flow + "/result.json")
                self.assertEqual(result["flow"], flow)
                self.assertEqual(result["head"], head)
                self.assertEqual(len(result["observations"]), 6)
                for observation in result["observations"]:
                    self.assertTrue(observation["pass"])
                    self.assertEqual(observation["actual"], observation["expected"])
                if host == "windows":
                    self.assertEqual(run["native_head"], head)
                    native = result["native"]
                    self.assertEqual(native["build_head"], head)
                    self.assertEqual(native["binary_sha256"], run["native"]["sha256"])
                    for artifact in native["artifacts"]:
                        self.check_file(flow, artifact["path"], artifact["sha256"])
                else:
                    self.assertEqual(result["build_head"], head)
                    for observation in result["observations"]:
                        self.assertTrue((HERE / flow / (observation["id"] + ".png")).is_file())

    def check_file(self, folder, name, digest):
        self.assertEqual(hashlib.sha256((HERE / folder / name).read_bytes()).hexdigest(), digest, name)


if __name__ == "__main__":
    unittest.main()
