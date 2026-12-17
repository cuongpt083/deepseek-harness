"""Sinh phụ lục inventory cho bộ tài liệu coworker-bundle (stdlib, chỉ đọc).

Chạy:  NGTUTORBOT_REPO=<repo nguồn> python3 <bundle>/tools/gen_inventory.py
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
    raise SystemExit("đặt NGTUTORBOT_REPO trỏ tới repo NGTutorBot chứa SHA baseline")
REPO = Path(os.environ["NGTUTORBOT_REPO"])
BASELINE = "b8525312b2a2dc836698c86f0604c0c34c80ad29"
ROOTS = ["coworker", "llm_proxy", "providers/anthropic_oauth.py", "providers/patcher"]
OUT = Path(__file__).resolve().parents[1] / "08-phu-luc-inventory.md"
TOOL_RE = re.compile(r'^([A-Z_]+_TOOL)\s*=\s*"([^"]+)"', re.M)


def snapshot_files(root: str) -> list[str]:
    result = subprocess.run(
        ["git", "ls-tree", "-r", "--name-only", "-z", BASELINE, "--", f"nanobot/{root}"],
        cwd=REPO, capture_output=True, check=True,
    )
    return sorted(path for path in result.stdout.decode("utf-8").split("\0") if path.endswith(".py"))


def snapshot_text(path: str) -> str:
    result = subprocess.run(
        ["git", "show", f"{BASELINE}:{path}"], cwd=REPO, capture_output=True, check=True,
    )
    return result.stdout.decode("utf-8", errors="replace")


def module_rows() -> list[str]:
    rows: list[str] = []
    for root in ROOTS:
        for path in snapshot_files(root):
            if "__pycache__" in Path(path).parts or "tests" in Path(path).parts:
                continue
            src = snapshot_text(path)
            tree = ast.parse(src)
            classes = [n.name for n in tree.body if isinstance(n, ast.ClassDef)]
            funcs = [
                n.name
                for n in tree.body
                if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                and not n.name.startswith("_")
            ]
            rel = path.removeprefix("nanobot/")
            lines = len(src.splitlines())
            rows.append(
                f"| `{rel}` | {lines} | {', '.join(classes) or '—'} | {', '.join(funcs) or '—'} |"
            )
    return rows


def tool_rows() -> list[str]:
    rows: list[str] = []
    for path in snapshot_files("coworker"):
        if "__pycache__" in Path(path).parts:
            continue
        for const, value in TOOL_RE.findall(snapshot_text(path)):
            rows.append(f"| `{value}` | `{const}` | `{path.removeprefix('nanobot/')}` |")
    return rows


def main() -> int:
    sha = BASELINE
    parts = [
        "# Phụ lục: inventory sinh tự động",
        "",
        f"- Baseline snapshot: `{sha}`",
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
