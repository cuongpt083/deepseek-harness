"""Sinh phụ lục inventory cho bộ tài liệu coworker-bundle (stdlib, chỉ đọc).

Chạy:  python3 <bundle>/tools/gen_inventory.py   (đặt NGTUTORBOT_REPO nếu repo nguồn không ở đường dẫn mặc định)
Ghi ra: <bundle>/08-phu-luc-inventory.md
"""

from __future__ import annotations

import ast
import os
import re
import subprocess
from pathlib import Path

# Repo nguồn (NGTutorBot) chứa mã được quét; đường dẫn lấy từ biến môi trường NGTUTORBOT_REPO.
if "NGTUTORBOT_REPO" not in os.environ:
    raise SystemExit("đặt NGTUTORBOT_REPO trỏ tới checkout NGTutorBot ở đúng SHA baseline")
REPO = Path(os.environ["NGTUTORBOT_REPO"])
PKG = REPO / "nanobot"
ROOTS = ["coworker", "llm_proxy"]
OUT = Path(__file__).resolve().parents[1] / "08-phu-luc-inventory.md"
TOOL_RE = re.compile(r'^([A-Z_]+_TOOL)\s*=\s*"([^"]+)"', re.M)


def head_sha() -> str:
    return subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=REPO, capture_output=True, text=True, check=True
    ).stdout.strip()


def module_rows() -> list[str]:
    rows: list[str] = []
    for root in ROOTS:
        for path in sorted((PKG / root).rglob("*.py")):
            if "__pycache__" in path.parts or "tests" in path.parts:
                continue
            src = path.read_text(encoding="utf-8", errors="replace")
            tree = ast.parse(src)
            classes = [n.name for n in tree.body if isinstance(n, ast.ClassDef)]
            funcs = [
                n.name
                for n in tree.body
                if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                and not n.name.startswith("_")
            ]
            rel = path.relative_to(PKG).as_posix()
            lines = len(src.splitlines())
            rows.append(
                f"| `{rel}` | {lines} | {', '.join(classes) or '—'} | {', '.join(funcs) or '—'} |"
            )
    return rows


def tool_rows() -> list[str]:
    rows: list[str] = []
    for path in sorted((PKG / "coworker").rglob("*.py")):
        if "__pycache__" in path.parts:
            continue
        for const, value in TOOL_RE.findall(path.read_text(encoding="utf-8")):
            rows.append(f"| `{value}` | `{const}` | `{path.relative_to(PKG).as_posix()}` |")
    return rows


def main() -> int:
    sha = head_sha()
    parts = [
        "# Phụ lục: inventory sinh tự động",
        "",
        f"- Baseline HEAD: `{sha}`",
        "- Sinh bởi `docs/coworker-bundle/tools/gen_inventory.py` (AST, stdlib). Không sửa tay.",
        "- Chỉ liệt kê class và hàm công khai ở cấp module (không lồng); không có thân hàm.",
        "",
        "## A. Module, class, hàm công khai",
        "",
        "| File | Số dòng | Class | Hàm công khai |",
        "|---|---|---|---|",
        *module_rows(),
        "",
        "## B. Tên tool (hằng `*_TOOL`)",
        "",
        "| Tên tool gửi cho LLM | Hằng | File |",
        "|---|---|---|",
        *tool_rows(),
        "",
    ]
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n".join(parts), encoding="utf-8")
    print(f"wrote {OUT} ({len(parts)} lines), baseline {sha}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
