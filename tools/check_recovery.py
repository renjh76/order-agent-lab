"""Validate synthetic v1.14 exports and verify that inconsistent edits are rejected."""
from copy import deepcopy
import json
from pathlib import Path
import sys

from tools.verify_export import verify, require


def main(path):
    rows = json.loads(Path(path).read_text(encoding="utf-8"))
    require(len(rows) == 20, 'unexpected recovery export count')
    for record in rows:
        verify(record)
    sample = next(r for r in rows if {a['action'] for a in r['result']['recovery']['actions']}
                  == {'snapshot', 'recompute'})
    for i in range(8):
        changed = deepcopy(sample)
        result = changed['result']
        recovery = result['recovery']
        if i == 0:
            recovery['extra_calls'] = 1
        elif i == 1:
            recovery['extra_tokens'] = 1
        elif i == 2:
            recovery['actions'].append(recovery['actions'][0])
        elif i == 3:
            recovery['actions'][0]['tool'] = 'write_order'
        elif i == 4:
            recovery['actions'].pop()
        elif i == 5:
            recovery['state'] = 'clean'
        elif i == 6:
            result['derived']['average']['price'] = '10.21'
        else:
            result['answer'] = result['answer'].replace('10.20', '10.21')
        try:
            verify(changed)
        except ValueError:
            continue
        raise AssertionError(f'tampered record {i} accepted')
    print('PASS 20 recovery exports and 8 rejected edits')


if __name__ == '__main__':
    main(sys.argv[1])
