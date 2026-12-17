"""Kiểm mọi trích dẫn `path:line` nằm trên dòng [V] trong bộ tài liệu.

Đọc từng file .md trong docs/coworker-bundle (không đệ quy vào tools/), tìm
`nanobot/...py:N` hoặc `nanobot/...py:N–M`, rồi đọc dòng đó tại baseline
bằng `git show <SHA>:<path>`. Trích dẫn hợp lệ nếu dòng tồn tại; in cả nội dung
dòng để người đọc tự đối chiếu. Chỉ kiểm tồn tại dòng, không kiểm ngữ nghĩa.

Chạy:  python3 <bundle>/tools/check_cites.py   (đặt NGTUTORBOT_REPO nếu repo nguồn không ở đường dẫn mặc định)
Thoát 0 nếu mọi trích dẫn [V] đều hợp lệ, 1 nếu có lỗi.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

# Repo nguồn (NGTutorBot) chứa SHA baseline; đường dẫn lấy từ biến môi trường NGTUTORBOT_REPO.
if "NGTUTORBOT_REPO" not in os.environ:
    raise SystemExit("đặt NGTUTORBOT_REPO trỏ tới checkout NGTutorBot ở đúng SHA baseline")
REPO = Path(os.environ["NGTUTORBOT_REPO"])
BUNDLE = Path(__file__).resolve().parents[1]
SHA = "b8525312b2a2dc836698c86f0604c0c34c80ad29"
CITE = re.compile(r"`((?:nanobot/)?(?:coworker|llm_proxy|webui|config|cli|agent|providers)/[\w/]+\.py):(\d+)(?:[–-](\d+))?`")


def line_at(path: str, lineno: int) -> str | None:
    out = subprocess.run(
        ["git", "show", f"{SHA}:{path}"], cwd=REPO, capture_output=True, text=True
    )
    if out.returncode != 0:
        return None
    lines = out.stdout.splitlines()
    if 1 <= lineno <= len(lines):
        return lines[lineno - 1].strip()
    return None


def main() -> int:
    bad = 0
    total = 0
    for md in sorted(BUNDLE.glob("*.md")):
        for n, text in enumerate(md.read_text(encoding="utf-8").splitlines(), 1):
            if "[V]" not in text:
                continue
            for m in CITE.finditer(text):
                path, start = m.group(1), int(m.group(2))
                if not path.startswith("nanobot/"):
                    path = "nanobot/" + path
                total += 1
                content = line_at(path, start)
                if content is None:
                    bad += 1
                    print(f"FAIL {md.name}:{n} {path}:{start} (không tồn tại tại {SHA[:9]})")
                else:
                    print(f"ok   {md.name}:{n} {path}:{start} | {content[:90]}")
    print(f"\n{total} trích dẫn [V], {bad} lỗi")
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
