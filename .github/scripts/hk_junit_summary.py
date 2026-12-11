"""Print the steps of an hk JUnit report as a Markdown table.

Usage: python3 hk_junit_summary.py REPORT

The hk workflow adds the output to the job summary. The job log has the
output of each step that failed.
"""

import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def result(case: ET.Element) -> str:
    if case.find("failure") is not None or case.find("error") is not None:
        return "**failed**"
    if case.find("skipped") is not None:
        return "skipped"
    return "passed"


def main() -> int:
    report = Path(sys.argv[1])
    print("### hk steps\n")
    if not report.is_file():
        print("hk wrote no report. Read the job log.")
        return 0

    cases = list(ET.parse(report).getroot().iter("testcase"))
    print("| Step | Result | Time |")
    print("| --- | --- | ---: |")
    for case in cases:
        seconds = float(case.get("time") or 0)
        print(f"| `{case.get('name', '')}` | {result(case)} | {seconds:.1f} s |")
    failed = sum(result(case) == "**failed**" for case in cases)
    print(f"\n{len(cases)} steps, {failed} failed.")
    if failed:
        print("The job log has the output of each step that failed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
