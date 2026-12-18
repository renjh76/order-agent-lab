"""Offline checks for single and paired Order Lab cash snapshots."""
import argparse
import json
import re
import sys
from datetime import datetime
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


def verify_execution(result, snapshots):
    """Verify the exported dependency order independently of Worker traversal."""
    execution = result.get('execution')
    handoffs = result.get('collaboration', {}).get('handoffs', [])
    marked = any(isinstance(h, dict) and h.get('work') == 'coverage' for h in handoffs)
    if not marked and 'execution' not in result:  # pre-v1.11 export
        return
    require(marked and isinstance(execution, dict), '任务清单或覆盖记录缺失')
    tasks, repaired = execution.get('tasks'), execution.get('repaired')
    plan = result.get('plan')
    sections = {'refund', 'fills', 'status', 'balance', 'fees', 'price', 'frozen'}
    deps = {'average': ['fills'], 'released': ['fills', 'refund'], 'allocation': ['frozen', 'released']}
    require(isinstance(plan, list) and all(isinstance(k, str) and k in sections for k in plan)
            and len(set(plan)) == len(plan), '核验项未识别或重复')
    keys = set(plan) | set(result['derived'])
    require(isinstance(tasks, list) and len(tasks) == len(keys), '任务数不一致')
    seen = set()
    for task in tasks:
        key = task.get('key') if isinstance(task, dict) else None
        require(isinstance(key, str) and key in keys and key not in seen, '任务缺失或重复')
        require(task.get('after') == deps.get(key, []) and seen.issuperset(task['after']), '计算依赖或执行顺序不正确')
        require(task.get('source') in ('question', 'dependency', 'prior', 'supplement'), '任务来源不正确')
        if task['source'] == 'prior':
            require(result.get('context', {}).get('inherited') is True, '任务未关联有效的上轮上下文')
        seen.add(key)
    require(isinstance(repaired, list) and all(isinstance(k, str) and k in keys for k in repaired)
            and len(set(repaired)) == len(repaired), '补全记录不正确')
    for snapshot in snapshots:
        oid = snapshot['order']['order_id']
        for key, tool in [('fills', 'list_fills'), ('refund', 'check_refund')]:
            n = sum(e['name'] == tool and e['args'].get('order_id') == oid for e in result['events'])
            require(n == int(key in keys), '任务和账本工具调用不匹配')
    if 'fees' in keys:
        require('费用为 0.00 元' in result['answer'], '费用核验缺失或有误')


def verify_iteration(result, snapshots):
    """Check bounded trace consistency against the already replayed order ledger."""
    loop = result.get('iteration')
    routing = result.get('routing') or {}
    if loop is None:
        require(routing.get('policy') not in ('react', 'hybrid'), '多步规划缺少核验轨迹')
        return
    require(isinstance(loop, dict) and loop.get('policy') == routing.get('policy'), '规划策略不一致')
    maximum = 0 if routing.get('selected') == 'rules' else 3 if loop['policy'] == 'react' else 1
    require(loop.get('limits') == dict(turns=maximum, tokens=3800, output=96, ms=18000), '规划上限不一致')
    calls = result['metrics'].get('external_calls')
    steps = loop.get('turns')
    require(type(calls) is int and 0 <= calls <= maximum and isinstance(steps, list)
            and 1 <= len(steps) <= 4 and all(isinstance(s, dict) for s in steps), '调用数或步骤越界')
    last = steps[-1]
    require(last.get('action') == 'verify' and last.get('actor') == 'local'
            and last.get('items') == result['plan'] + result['collaboration']['goals'], '最终核验项不一致')
    valid = sum(s.get('actor') == 'model' for s in steps)
    require(valid == loop.get('valid') and valid <= calls <= valid + 1
            and loop.get('stop') == (routing.get('fallback') or 'complete'), '模型请求记录不一致')
    probes = steps[:-1]
    if result.get('raw_plan') is not None:
        require(probes and probes[-1].get('action') == 'finish' and probes[-1].get('actor') == 'model'
                and valid == calls and not routing.get('fallback'), '模型计划缺失')
        proposed = probes[-1].get('items')
        require(isinstance(proposed, list) and proposed and all(isinstance(k, str) for k in proposed)
                and len(set(proposed)) == len(proposed), '模型核验项不正确')
        expanded = set(proposed)
        if 'allocation' in expanded:
            expanded.update(('frozen', 'released'))
        if 'released' in expanded:
            expanded.update(('refund', 'fills'))
        if 'average' in expanded:
            expanded.add('fills')
        require(expanded == set(result['raw_plan'] + loop['rawGoals']), '模型步骤与提议不一致')
        probes = probes[:-1]
    cond = loop.get('condition')
    if not cond:
        require(not probes, '存在无条件的检查步骤')
        return
    require(len(snapshots) == 1 and isinstance(cond, dict) and len(probes) in (1, 2), '条件检查范围不符')
    rows = snapshots[0]['audit']['ledger']
    facts = dict(filled=any(r['event'] == 'FILL' for r in rows), cancelled=any(r['event'] == 'CANCEL' for r in rows),
                 held=sum(amount(r['frozen_delta']) for r in rows) > 0)
    test = cond.get('test')
    require(isinstance(test, str) and test in facts and cond.get('value') is facts[test], '条件与流水不符')
    for i, step in enumerate(probes):
        require(step.get('action') == 'probe' and step.get('test') == test
                and step.get('source') == ('order', 'ledger')[i]
                and (step.get('actor') == 'local' or step.get('actor') == 'model' and loop['policy'] == 'react')
                and (step.get('value') is facts[test] if i == len(probes)-1 else step.get('value') == 'unavailable'),
                '条件检查步骤不一致')


def verify_derived(result, snapshots):
    """Rebuild cooperative outputs from verified ledger deltas. Legacy exports have neither field."""
    if 'derived' not in result and 'collaboration' not in result:
        return
    team, facts = result.get('collaboration'), result.get('derived')
    require(isinstance(team, dict) and isinstance(facts, dict), '协作记录不完整')
    rows = [r for snapshot in snapshots for r in snapshot['audit']['ledger']]
    require(team.get('approved') is True and team.get('rounds') in (1, 2) and
            team.get('checked') == len(rows), '独立复核状态或流水条数不一致')
    goals = team.get('goals')
    require(isinstance(goals, list) and all(k in ('released', 'average', 'allocation') for k in goals)
            and len(goals) == len(set(goals)) and set(goals) == set(facts), '协作目标和计算项不一致')
    require('allocation' not in goals or 'released' in goals, '资金分解缺少释放金额')
    verify_execution(result, snapshots)
    verify_iteration(result, snapshots)
    def fmt(n):
        return f'{Decimal(n) / 100:.2f}'
    total = lambda event: sum(amount(r['available_delta']) for r in rows if r['event'] == event)
    improved, refund, initial = total('FILL'), total('CANCEL'), -total('RESERVE')
    held = sum(amount(r['frozen_delta']) for r in rows)
    spent = sum(amount(r['spent_delta']) for r in rows)
    quantity = sum(f['quantity'] for s in snapshots for f in s['audit']['fills'])
    mean = fmt((spent * 2 + quantity) // (quantity * 2)) if quantity else None
    expected = {
        'released': dict(improved=fmt(improved), refund=fmt(refund), total=fmt(improved + refund)),
        'allocation': dict(initial=fmt(initial), spent=fmt(spent), reserved=fmt(held), released=fmt(initial - held - spent)),
        'average': dict(spent=fmt(spent), quantity=quantity, price=mean)
    }
    require(all(facts[k] == expected[k] for k in goals), '合计释放、资金分解或成交均价与流水不符')
    if 'average' in goals:
        require(type(facts['average']['quantity']) is int, '成交数量格式不正确')
    answer = result.get('answer', '')
    if 'released' in goals:
        require(f'合计释放 {fmt(improved + refund)} 元' in answer, '正文释放总额与流水不符')
    if 'average' in goals:
        require((f'成交均价 {mean} 元/股' if quantity else '暂无成交均价') in answer, '正文均价与流水不符')
    if 'allocation' in goals:
        require((f'初始冻结 {fmt(initial)} 元 ＝ 成交支出 {fmt(spent)} 元 ＋ 剩余冻结 {fmt(held)} 元'
                 f' ＋ 已释放 {fmt(initial-held-spent)} 元。') in answer, '正文资金分解与流水不符')


def verify_recovery(result):
    """Check action consistency with the trace. Old exports have no recovery block."""
    if 'recovery' not in result:
        return
    rec = result['recovery']
    require(isinstance(rec, dict) and set(rec) == {'v', 'state', 'actions', 'extra_calls', 'extra_tokens'}
            and type(rec['v']) is int and rec['v'] == 1, '纠错协议不匹配')
    require(all(type(rec[k]) is int and rec[k] == 0 for k in ('extra_calls', 'extra_tokens')),
            '本地恢复不能追加模型费用')
    actions = rec['actions']
    require(isinstance(actions, list) and len(actions) <= 7 and
            rec['state'] == ('recovered' if actions else 'clean'), '纠错状态不一致')
    allowed = {'calculation': 'recompute', 'missing_fact': 'recompute', 'missing_rule': 'retrieve',
               'missing_read': 'snapshot', 'timeout': 'snapshot', 'provider': 'rules',
               'scope': 'replan', 'probe': 'ledger', 'missing_output': 'render'}
    seen = set()
    for action in actions:
        require(isinstance(action, dict) and isinstance(action.get('issue'), str) and
                action['issue'] in allowed and allowed[action['issue']] == action.get('action'),
                '未识别的恢复动作')
        key = action['action']
        require(key not in seen, '恢复动作重复')
        seen.add(key)
        if key == 'snapshot':
            require(set(action) == {'issue', 'action', 'tool'} and
                    any(e['name'] == action['tool'] and e['ok'] for e in result['events']),
                    '缺少已核验的工具记录')
        else:
            require(set(action) == {'issue', 'action'}, '恢复动作包含额外字段')
    team = result['collaboration']
    repairs = {h['agent'] for h in team['handoffs'] if h['work'] == 'repair'}
    require(('recompute' in seen) == ('ledger' in repairs) and ('retrieve' in seen) == ('retrieval' in repairs)
            and (team['rounds'] == 2) == bool(seen & {'recompute', 'retrieve'}), '复核轮次或补查轨迹不一致')
    require(('rules' in seen) == bool(result.get('reason')) and
            ('replan' in seen) == any(s['state'] == 'replan' for s in result['steps']) and
            ('render' in seen) == bool(result.get('execution', {}).get('repaired')) and
            ('ledger' in seen) == any(t.get('value') == 'unavailable'
                                    for t in result.get('iteration', {}).get('turns', [])),
            '规划、条件或交付记录不一致')


def verify_memory(record):
    """Validate the compact window only. An export cannot authenticate its source."""
    result = record['result']
    context = result.get('context') or {}
    if 'memory' not in context:
        return
    memory = context['memory']
    require(isinstance(memory, dict) and set(memory) == {'origin', 'edit', 'offset', 'frames'}, '记忆结构无效')
    frames = memory['frames']
    origin, edit, offset = memory['origin'], memory['edit'], memory['offset']
    require(isinstance(frames, list) and 1 <= len(frames) <= 4 and type(offset) is int, '记忆窗口越界')
    require(origin in ('direct', 'switch', 'repeat', 'append', 'recall', 'preference') and
            edit in ('keep', 'only', 'add', 'remove'), '记忆来源或变更不明')
    require(1 <= offset <= 4 if origin == 'recall' else offset == int(origin in ('switch', 'repeat', 'append')),
            '回看轮次不一致')
    require(context.get('inherited') is (offset > 0 and edit != 'only'), '上下文关联不一致')
    if origin in ('recall', 'preference'):
        require(result['metrics']['external_calls'] == 0, '记忆命令不应调用模型')
    else:
        require(edit == 'keep', '普通提问不可修改偏好')
    topics = {'status', 'fills', 'price', 'balance', 'refund', 'frozen', 'fees', 'average', 'released', 'allocation'}

    def expand(keys):
        require(isinstance(keys, list) and 1 <= len(keys) <= len(topics) and
                all(isinstance(k, str) and k in topics for k in keys) and len(set(keys)) == len(keys), '记忆核验项无效')
        full = set(keys)
        if 'allocation' in full:
            full.update(('frozen', 'released'))
        if 'released' in full:
            full.update(('fills', 'refund'))
        if 'average' in full:
            full.add('fills')
        return full

    start = round(datetime.fromisoformat(record['started_at'].replace('Z', '+00:00')).timestamp() * 1000)
    last, rev = start, result['evidence']['revision']
    for i, frame in enumerate(frames):
        require(isinstance(frame, dict) and set(frame) in ({'at', 'revision', 'keys'}, {'at', 'revision', 'keys', 'when'}),
                '记忆中有多余或缺失字段')
        require(type(frame['at']) is int and start-300000 < frame['at'] <= last and
                type(frame['revision']) is int and 0 < frame['revision'] <= rev, '摘要时间或账本版本无效')
        if i == 0:
            require((frame['at'], frame['revision']) == (last, rev), '最新摘要与当前记录不符')
            require(expand(frame['keys']) == set(result['plan']) | set(result['derived']), '记忆与已核验项目不一致')
        last, rev = frame['at'], frame['revision']
        expand(frame['keys'])
        if 'when' in frame:
            arm = frame['when']
            require(isinstance(arm, dict) and set(arm) == {'test', 'yes', 'no'} and
                    arm['test'] in ('held', 'cancelled', 'filled'), '条件摘要无效')
            yes, no = expand(arm['yes']), expand(arm['no'])
            if i == 0:
                cond = (result.get('iteration') or {}).get('condition') or {}
                require(cond.get('test') == arm['test'] and expand(frame['keys']) == (yes if cond.get('value') else no),
                        '当前条件与记忆分支不符')
    if offset < len(frames):
        require(context['revision_changed'] is (context['inherited'] and
                frames[offset]['revision'] != frames[0]['revision']), '账本刷新标记不一致')


def verify_workflow(record):
    """Rebuild the dependency graph independently of the Worker and check the saved sequence."""
    result = record['result']
    if not result or 'workflow' not in result:
        return
    w = result['workflow']
    require(isinstance(w, dict), '无效任务')
    ids = [record['order_id']]
    if record.get('compare_order_id'):
        ids.append(record['compare_order_id'])
    require(w.get('state') == 'completed' and w.get('run') == record['run_id'] and
            w.get('question') == record['question'] and w.get('order_ids') == ids and
            result['metrics']['external_calls'] == 0 and result['model'] == 'rules' and
            result['collaboration']['approved'] is True, '分步任务范围不一致')
    counters = ('seq', 'revision', 'created', 'expires', 'retained', 'invalidated', 'replans',
                'retries', 'completed', 'elapsed_ms')
    require(all(type(w.get(k)) is int and w[k] >= 0 for k in counters), '任务计数无效')
    start = round(datetime.fromisoformat(record['started_at'].replace('Z', '+00:00')).timestamp() * 1000)
    end = round(datetime.fromisoformat(record['completed_at'].replace('Z', '+00:00')).timestamp() * 1000)
    rev = w['revision']
    require(w['created'] <= start <= end < w['expires'] <= w['created'] + 1800000 and
            end - w['created'] == w['elapsed_ms'] and w['retries'] <= 2 and
            rev == result['evidence']['revision'] and w['replans'] < rev and
            (w['replans'] or not (w['retained'] or w['invalidated'])), '任务时间或版本不一致')
    orders = ['order' + str(i) for i in range(len(ids))]
    expected = {k: [] for k in orders}
    expected['rules'] = orders
    for i, key in enumerate(orders):
        for kind in ('fills', 'refund', 'cash'):
            if kind == 'cash' or kind in result['plan']:
                expected[kind + str(i)] = [key]
    if len(ids) == 2:
        expected['pair'] = orders
    for key in result['derived']:
        fills = ['fills' + str(i) for i in range(len(ids))]
        refunds = ['refund' + str(i) for i in range(len(ids))]
        links = {'average': fills, 'released': fills + refunds, 'allocation': orders + ['released']}
        require(key in links, '未知派生目标')
        expected[key] = links[key]
    expected['review'] = list(expected)
    require(isinstance(w.get('nodes'), list) and len(w['nodes']) == w['completed'] == len(expected),
            '任务节点数量不一致')
    seen = {}
    retained = snapshots = 0
    for n in w['nodes']:
        require(isinstance(n, dict) and isinstance(n.get('key'), str), '节点无效')
        key = n['key']
        require(key not in seen and key in expected and n.get('after') == expected[key] and
                n.get('state') == 'done' and n.get('via') in ('direct', 'snapshot') and
                type(n.get('seq')) is int and 1 < n['seq'] <= w['seq'] and
                type(n.get('rev')) is int and 0 < n['rev'] <= rev, '节点、进度或依赖不一致')
        require(all(d in seen and seen[d]['seq'] < n['seq'] and seen[d]['rev'] <= n['rev']
                    for d in expected[key]), '前置节点尚未完成')
        if key.startswith('cash') or key == 'review':
            require(n['rev'] == rev, '账户级证据来自旧版本')
        if n['via'] == 'snapshot':
            require(re.fullmatch(r'(order|fills|cash|refund)[01]', key), '非法快照路径')
            snapshots += 1
        retained += int(n['rev'] < rev)
        seen[key] = n
    require(seen['review']['seq'] == w['seq'] and retained == w['retained'] and
            snapshots <= w['retries'], '最终检查点或复用统计不一致')


def verify_queue(record):
    """Check the queue receipt against the independently verified final checkpoint."""
    result = record['result']
    if not result or 'queue' not in result:
        return
    q = result['queue']
    w = result.get('workflow')
    fields = {'priority', 'created', 'started', 'finished', 'deadline', 'waiting_ms', 'elapsed_ms',
              'retries', 'takeovers', 'checkpoints'}
    require(isinstance(q, dict) and isinstance(w, dict) and set(q) == fields and
            all(type(x) is int and x >= 0 for x in q.values()), '任务调度回执无效')
    review = round(datetime.fromisoformat(record['started_at'].replace('Z', '+00:00')).timestamp() * 1000)
    require(q['priority'] in (0, 1) and q['retries'] <= 2 and q['takeovers'] <= 2 and
            q['checkpoints'] == w['seq'], '调度优先级、重试或检查点异常')
    require(q['created'] == w['created'] <= q['started'] <= review <= q['finished'] < q['deadline']
            and q['deadline'] == min(w['expires'], q['created'] + 120000) and
            q['waiting_ms'] == q['started'] - q['created'] and
            q['elapsed_ms'] == w['elapsed_ms'] == q['finished'] - q['created'], '调度耗时与执行时间不一致')


def verify(record):
    """Verify every selected order, and recompute comparison data from both snapshots."""
    result = record['result'] or {}
    verify_memory(record)
    verify_recovery(result)
    verify_workflow(record)
    verify_queue(record)
    comparison = result.get('comparison')
    secondary = record.get('compare_order_id')
    events = result.get('events', [])
    pairs = [event for event in events if event.get('name') == 'compare_orders']
    if comparison is None and secondary is None:
        require(not pairs, '缺少第二笔订单的快照')
        summary = verify_single(record)
        verify_derived(result, [result['evidence']])
        return summary
    primary = record['order_id']
    require(secondary and secondary != primary and comparison and
            comparison['order_id'] == secondary, '对比订单号不一致')
    require(result['metrics']['tool_calls'] == len(events), '工具调用数量不一致')
    require(len(pairs) == 1 and pairs[0]['ok'] is True and
            pairs[0]['args']['order_ids'] == [primary, secondary], '缺少订单比较记录')
    a, b = result['evidence'], comparison['evidence']
    require(a['revision'] == b['revision'] and a['audit']['account'] == b['audit']['account'],
            '两单不属于同一版账本')
    require(not {x['id'] for x in a['audit']['ledger']} & {x['id'] for x in b['audit']['ledger']},
            '两单流水重复')
    for event in events:
        require(event['ok'] is True and event['name'] in {
            'lookup_order', 'lookup_rule', 'reconcile_cash', 'list_fills', 'check_refund', 'compare_orders'
        }, '存在不支持的工具或失败记录')
        if event['name'] not in {'lookup_rule', 'compare_orders'}:
            require(event['args']['order_id'] in (primary, secondary), '工具引用了未选择的订单')
    summaries = []
    for oid, snapshot in [(primary, a), (secondary, b)]:
        sub = [e for e in events if e['args'].get('order_id') == oid]
        require(sum(e['name'] == 'lookup_order' for e in sub) == 1 and
                sum(e['name'] == 'reconcile_cash' for e in sub) == 1, '单笔核验工具数量不一致')
        subresult = dict(result, evidence=snapshot, events=sub, metrics={'tool_calls': len(sub)})
        summaries.append(verify_single(dict(record, order_id=oid, result=subresult)))
    totals, leaders = {}, {}
    for key in ['spent', 'reserved', 'price_improvement_released', 'cancel_released', 'filled_quantity']:
        is_qty = key == 'filled_quantity'
        x, y = [item['order'][key] if is_qty else amount(item['order'][key]) for item in (a, b)]
        totals[key] = x + y if is_qty else f'{Decimal(x+y)/100:.2f}'
        leaders[key] = {'order_id': None if x == y else primary if x > y else secondary,
                        'difference': abs(x-y) if is_qty else f'{Decimal(abs(x-y))/100:.2f}'}
    require(comparison['totals'] == totals and comparison['leaders'] == leaders and
            pairs[0]['output'] == {'totals': totals, 'leaders': leaders}, '两单合计或差额不一致')
    for field, money_key in [('frozen', 'reserved'), ('spent', 'spent')]:
        require(amount(a['audit']['account'][field]) >= amount(totals[money_key]),
                '账户快照小于所选两单总额')
    verify_derived(result, [a, b])
    return '\n'.join(summaries + [f"两单合计支出 {totals['spent']} 元，冻结 {totals['reserved']} 元。"])


def verify_single(record):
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
        require(order.get(field, cash[field]) == cash[field] and
                amount(cash[field]) == sum(row[1] for row in actual if row[0] == event),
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
        if e['ok'] and e['name'] == 'list_fills':
            require(e['args']['order_id'] == oid and e['output'] == fills, '成交明细工具记录不一致')
        if e['ok'] and e['name'] == 'check_refund':
            require(e['args']['order_id'] == oid and e['output'] == {
                'count': int(bool(order['cancelled_quantity'])), 'released': cash['cancel_released']
            }, '撤单工具记录不一致')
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
