from zipfile import ZipFile
from tools.source_bundle import build


def test_source_distribution(tmp_path):
    target = tmp_path / "order-lab.zip"
    build(target)
    with ZipFile(target) as archive:
        names = set(archive.namelist())
    assert {"order-lab/LICENSE", "order-lab/examples/portfolio.html", "order-lab/bench/portfolio.html",
            "order-lab/体验作品.cmd", "order-lab/tools/source_bundle.py",
            "order-lab/orderlab/rulebook.json"}.issubset(names)
    assert not any(s in path for path in names for s in
                   ("/artifacts/", "/.env", "/.venv/", "/data/", "/.git/", ".db", ".sqlite", ".pyc"))
