"""Offline arithmetic checks for a single exported Order Lab cash snapshot."""
import argparse
import json
import re
import sys
from decimal import Decimal
from pathlib import Path

from orderlab.audit import replay


class MissingEvidence(ValueError):
    """A legacy or non-cash run has no per-event evidence."""


def require(condition, message):
    if not condition:
        raise ValueError(message)


def amount(value):
    require(isinstance(value, str) and re.fullmatch(r'-?[0-9]{1,16}\.[0-9]{2}', value),
            '金额应为两位小数字符串')
    return int(Decimal(value) * 100)


def ordered(rows, oid):
    require(isinstance(rows, list), '明细格式错误')
    previous = 0
    for row in rows:
        require(row['order_id'] == oid, '明细混入其他订单')
        require(type(row['id']) is int and row['id'] > previous, '明细编号重复或顺序错误')
        previous = row['id']
    return rows


def verify(record):
    """Recompute from order + fills and compare with the stored ledger and tool trace."""
    require(record['schema_version'] == 2 and record['simulation'] is True, '不是支持的模拟记录')
    result = record['result'] or {}
    evidence = result.get('evidence') or {}
    if 'audit' not in evidence:
        raise MissingEvidence('缺少逐笔快照。旧版记录或未核对资金的问答只能查看已有证据。')
    audit = evidence['audit']
    require(audit['version'] == 1, '不支持的明细版本')
    require(record['status'] == result['status'], '记录状态不一致')
    order = evidence['order']
    oid = order['order_id']
    require(oid == record['order_id'] and re.fullmatch(r'O-[0-9]{6,10}', oid), '订单号不一致')
    ledger = ordered(audit['ledger'], oid)
    fills = ordered(audit['fills'], oid)
    require(ledger and 0 < ledger[-1]['id'] <= evidence['revision'], '流水与版本不一致')
    expected = replay(order['quantity'], amount(order['limit_price']),
                      [(f['quantity'], amount(f['price'])) for f in fills],
                      ledger[-1]['event'] == 'CANCEL')
    actual = [(r['event'], amount(r['available_delta']), amount(r['frozen_delta']),
               amount(r['spent_delta'])) for r in ledger]
    require(expected.entries == actual, '逐笔流水与委托、成交不一致')
    require(order['status'] == expected.status and order['filled_quantity'] == expected.filled
            and amount(order['spent']) == expected.spent and amount(order['reserved']) == expected.reserved,
            '订单状态、成交或冻结不一致')
    remaining = order['quantity'] - expected.filled
    opened = remaining if expected.reserved else 0
    require((order['remaining_quantity'], order['open_quantity'], order['cancelled_quantity'])
            == (remaining, opened, remaining - opened), '剩余数量不一致')
    cash = evidence['cash']
    require(cash['order'] == order and amount(cash['fees']) == 0, '资金快照与订单或模拟规则不一致')
    for field, event in [('cancel_released', 'CANCEL'), ('price_improvement_released', 'FILL')]:
        require(amount(cash[field]) == sum(row[1] for row in actual if row[0] == event),
                '释放金额与流水不一致')
    account = audit['account']
    initial, available, frozen, spent = (amount(account[k]) for k in ('initial','available','frozen','spent'))
    require(min(available, frozen, spent) >= 0 and initial == available + frozen + spent
            and frozen >= expected.reserved and spent >= expected.spent, '账户快照不守恒或小于本单余额')
    required_checks = {'cash_conserved', 'order_totals_match', 'ledger_matches',
                       'order_ledger_matches', 'order_reserves_match', 'fills_match'}
    require(required_checks.issubset(cash['checks']) and cash['consistent'] is True
            and amount(cash['checks']['cash_drift']) == 0
            and all(v is True for k,v in cash['checks'].items() if k != 'cash_drift'), '快照报告核对异常')
    events = result['events']
    require(result['metrics']['tool_calls'] == len(events), '工具调用数量不一致')
    outputs = [e for e in events if e['ok'] and e['name'] == 'reconcile_cash']
    require(outputs and all(e['args']['order_id'] == oid and e['output'] == cash for e in outputs),
            '资金核对工具记录与快照不一致')
    for e in events:
        if e['ok'] and e['name'] == 'lookup_order':
            require(e['args']['order_id'] == oid and e['output'] == order, '查询工具与快照不一致')
    return (f"{oid} · 版本 {evidence['revision']} · {len(fills)} 笔成交 · {len(ledger)} 条流水\n"
            f"支出 {order['spent']} 元，成交价差释放 {cash['price_improvement_released']} 元，"
            f"撤单释放 {cash['cancel_released']} 元，剩余冻结 {order['reserved']} 元。")


def unique_keys(pairs):
    data = dict(pairs)
    require(len(data) == len(pairs), 'JSON 出现重复字段')
    return data


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file', type=Path)
    args = parser.parse_args(argv)
    try:
        result = verify(json.loads(args.file.read_text(encoding='utf-8-sig'), object_pairs_hook=unique_keys))
    except MissingEvidence as exc:
        print(f'证据不足：{exc}', file=sys.stderr)
        return 2
    except (OSError, KeyError, TypeError, AttributeError, ValueError, RecursionError) as exc:
        reason = str(exc) if type(exc) is ValueError else '文件不可读或格式错误'
        print(f'未通过：{reason}', file=sys.stderr)
        return 1
    print('逐笔核对通过 · ' + result)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
