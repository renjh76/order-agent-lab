"""Cross-check deterministic Worker exports and a set of inconsistent edits."""
from copy import deepcopy
import json
from pathlib import Path
import sys

from tools.verify_export import require, verify


def main(path):
    records = json.loads(Path(path).read_text(encoding="utf-8"))
    require(len(records) == 14, 'unexpected workflow export count')
    for r in records:
        verify(r)
    sample = next(r for r in records if r['result']['workflow']['retained'] == 3)
    for i in range(12):
        r = deepcopy(sample)
        w = r['result']['workflow']
        nodes = {n['key']: n for n in w['nodes']}
        if i == 0:
            nodes['allocation']['after'].pop()
        elif i == 1:
            nodes['released']['seq'] = nodes['fills1']['seq']
        elif i == 2:
            nodes['cash0']['rev'] -= 1
            w['retained'] += 1
        elif i == 3:
            w['order_ids'].reverse()
        elif i == 4:
            w['question'] += '?'
        elif i == 5:
            w['state'] = 'paused'
        elif i == 6:
            w['seq'] += 1
        elif i == 7:
            nodes['review']['via'] = 'snapshot'
        elif i == 8:
            w['elapsed_ms'] += 1
        elif i == 9:
            w['nodes'].pop()
        elif i == 10:
            w['retries'] = 3
        else:
            w['retained'] += 1
        try:
            verify(r)
        except ValueError:
            continue
        raise AssertionError(f'inconsistent workflow {i} accepted')
    print(f'PASS {len(records)} workflow exports and 12 rejected edits')


if __name__ == '__main__':
    main(sys.argv[1])
