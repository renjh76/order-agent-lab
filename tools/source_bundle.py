"""Produce a local, reviewable source archive. Never zip a working directory wholesale."""
from hashlib import sha256
from pathlib import Path
import re
from zipfile import ZipFile, ZIP_DEFLATED

from orderlab import __version__

ROOT = Path(__file__).resolve().parents[1]
INCLUDE = (
    "LICENSE", "README.md", "pyproject.toml", "requirements.lock.txt", ".gitignore",
    ".github/workflows/tests.yml", "orderlab/*.py", "orderlab/rulebook.json",
    "web/index.html", "web/style.css", "web/app.js", "bench/*.py", "bench/*.html",
    "bench/cases.json", "bench/fixtures.json", "bench/reference/v03.json",
    "bench/reference/v04.json", "tests/__init__.py", "tests/conftest.py", "tests/test_*.py",
    "tools/*.py", "tools/rag_cases.json", "examples/portfolio.html", "examples/agent-eval.html",
    "examples/batch-vs-parallel.html", "examples/cash-demo.json", "examples/function-calling.html",
    "examples/rag.html", "examples/retry-recovery.html", "examples/session-memory.html",
    "docs/使用与实验手册.md", "docs/Agent自动化评测.md",
    "体验作品.cmd", "核验导出.cmd", "练习多轮对话.cmd", "练习规则检索.cmd",
    "启动演示.cmd", "配置模型.cmd", "运行Agent评测.cmd",
)


def files(root=ROOT):
    selected = {}
    for pattern in INCLUDE:
        matches = sorted(root.glob(pattern))
        if not matches:
            raise ValueError(f"Missing file group {pattern}")
        for path in matches:
            name = path.relative_to(root).as_posix()
            if path.resolve() != path.absolute() or not path.is_file() or path.name.startswith(".env"):
                raise ValueError(f"Refusing non-source file {name}")
            content = path.read_bytes()
            text = content.decode("utf-8-sig")
            if re.search(r"(?i)[a-z]:[\\/]+users[\\/]|-----BEGIN [^-\r\n]*PRIVATE KEY-----", text):
                raise ValueError(f"Personal path or private material in {name}")
            for key in re.findall(r"sk-[a-zA-Z0-9_-]{20,}", text):
                if not (name.startswith("tests/") and key.startswith(("sk-synthetic", "sk-test", "sk-fake"))):
                    raise ValueError(f"Unexpected key-like string in {name}")
            selected[name] = content
    return selected


def build(target):
    data = files()
    target.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(target, "w", compression=ZIP_DEFLATED) as archive:
        for name, content in sorted(data.items()):
            archive.writestr(f"order-lab/{name}", content)
    with ZipFile(target) as archive:
        if archive.testzip() is not None or len(archive.namelist()) != len(data):
            raise RuntimeError("Invalid source archive")
    return sha256(target.read_bytes()).hexdigest()


if __name__ == "__main__":
    dest = ROOT / "artifacts" / "release" / f"order-lab-v{__version__}-source.zip"
    print(build(dest), dest.name)
