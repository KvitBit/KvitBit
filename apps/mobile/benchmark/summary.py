"""Read adb logcat -v raw on stdin. Supply one profile and phase per file."""
import collections
import math
import re
import statistics
import sys

timings = collections.defaultdict(list)
peaks = [0, 0, 0]
runs = 0
profile = None
current = None
failed = 0
row = re.compile(
    r"(100|1000|10000)([12]) ([a-z]+)(?: ms=([\d.]+))? "
    r"elapsedMs=(\d+) peakRssKiB=(\d+) dbBytes=(\d+) walBytes=(\d+)"
)
for line in sys.stdin:
    failure = re.match(r"^(100|1000|10000)([12]) failed stage=([a-z]+) ", line)
    if failure:
        print("FAILED", *failure.groups())
        current = None
        failed += 1
        continue
    match = row.fullmatch(line.strip())
    if not match:
        continue
    size, rev, step, ms, elapsed, *usage = match.groups()
    key = int(size), "legacy" if rev == "1" else "sqlite"
    if profile is not None and key != profile:
        sys.exit("Separate the profiles before summarizing.")
    profile = key
    if step == "boot":
        if current is not None:
            sys.exit("Interrupted run before boot.")
        current = collections.defaultdict(list)
    if current is None:
        sys.exit("Missing boot. Check the log buffer.")
    peaks = list(map(max, peaks, map(int, usage)))
    if step == "cold":
        current["process-to-detail"].append(int(elapsed))
    elif step == "done":
        if "seed" not in current:
            for operation in ("detail", "list", "lookup", "edit", "enqueue", "drain"):
                if len(current[operation]) != 20:
                    sys.exit("Incomplete sample set for " + operation)
        for operation, samples in current.items():
            timings[operation].extend(samples)
        runs += 1
        current = None
    elif ms:
        current[step].append(float(ms))

if failed:
    sys.exit(f"{failed} failed run(s). No timing summary.")
if not runs or current is not None:
    sys.exit("Incomplete or failed run. No timing summary.")
print(*profile, "completed", runs, "peak RSS KiB / sampled DB bytes / WAL bytes", *peaks)
for step, values in sorted(timings.items()):
    p95 = sorted(values)[math.ceil(len(values) * 0.95) - 1]
    print(f"{step:20} n={len(values):3} median={statistics.median(values):.2f} p95={p95:.2f} ms")
