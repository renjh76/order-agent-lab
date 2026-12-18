"""Replay Worker answers and reject inconsistent queue receipts offline."""
from copy import deepcopy
import json
from pathlib import Path
import sys

from tools.verify_export import verify, require


def main(path):
    records = json.loads(Path(path).read_text(encoding="utf8"))
    require(len(records) == 15, 'unexpected queue export count')
    for record in records:
        verify(record)
    edits = dict(priority=2, waiting_ms=-1, elapsed_ms=120000, created=0, started=0,
                 finished=0, deadline=0, retries=3, takeovers=3, checkpoints=0)
    for key, value in edits.items():
        altered = deepcopy(records[0])
        altered['result']['queue'][key] = value
        try:
            verify(altered)
        except ValueError:
            continue
        raise AssertionError(f'accepted inconsistent {key}')
    print(f'PASS {len(records)} queue records and {len(edits)} rejected edits')


if __name__ == '__main__':
    main(sys.argv[1])
