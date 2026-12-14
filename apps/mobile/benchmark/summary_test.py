"""Run with python3 apps/mobile/benchmark/summary_test.py."""
from pathlib import Path
import subprocess
import sys
import unittest


class SummaryTest(unittest.TestCase):
    def test_multiple_failures_are_counted_and_refuse_timings(self):
        log = ("100002 boot elapsedMs=700 peakRssKiB=100 dbBytes=0 walBytes=0\n"
               "100002 failed stage=open elapsedMs=890 peakRssKiB=120 dbBytes=8 walBytes=4\n")
        result = subprocess.run(
            [sys.executable, Path(__file__).with_name("summary.py")],
            input=log * 3, capture_output=True, text=True, check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout.splitlines(), ["FAILED 10000 2 open"] * 3)
        self.assertIn("3 failed run", result.stderr)
        self.assertNotIn("median", result.stdout)


if __name__ == "__main__":
    unittest.main()
