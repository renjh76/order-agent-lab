from __future__ import annotations

import json
import os
import re
import time
from decimal import Decimal
from pathlib import Path
from typing import Literal

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import StructuredTool
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .domain import DomainError, Store, order_number
from .config import settings, public_config, provider_error, redact
from .rulebook import RULES

ROOT = Path(__file__).resolve().parents[1]
# One order lookup, one reconciliation and one lookup per rule topic.
# These are local reads, separate from the four reserved provider requests.
DEFAULT_TOOL_LIMIT = 2 + len(RULES)
# Python's \b treats Chinese characters as word characters. Only delimit
# identifiers against other ASCII identifier characters.
ORDER_REF = re.compile(r'(?<![A-Za-z0-9_])O-[0-9]+(?![A-Za-z0-9_])', re.I)
CASH_QUERY = re.compile(r'资金|退款|退回|退了|退还|撤单|撤销|对账|账本|流水|守恒|价差|费用|手续费|释放|成交规则|cash|refund|cancel|reconcil', re.I)


def referenced_orders(text):
    return {oid.upper() for oid in ORDER_REF.findall(text)}


def requests_trade(text):
    """Recognize direct instructions, not explanatory uses of the same verbs."""
    command = re.compile(
        r'(?:^|[，,。；;！？!?]|然后|接着|并且|再|并|先|(?=帮我|代我|请立即|直接))'
        r'(?:请|麻烦|帮我|给我|代我|直接|立即|现在|马上|替我)*'
        r'(?:(?:把|将)(?:这笔|该|当前|剩余|的|委托|订单|部分|O-\d+|\d+股)+)?'
        r'(?:撤单|撤销(?:剩余|这笔|当前|委托|订单|(?=[，,。！!]|$))|下单|买入|卖出)'
        r'(?!后|前|时|金额|状态|原因|规则|释放|怎么|为什么|的|是否|能否|退|费|价格|价差)',
        re.I,
    )
    return bool(command.search(re.sub(r'\s+', '', text)))


def cash_topic(question):
    if not CASH_QUERY.search(question):
        return None
    if re.search(r'撤单|撤销|退款|退回|退了|退还|refund|cancel', question, re.I):
        return 'cancel'
    if re.search(r'价差|手续费|费用|成交规则', question):
        return 'fill'
    return 'conservation'


def cash_topics(question):
    """Keep independent rule requests in one model turn, even under the four-turn budget."""
    primary = cash_topic(question)
    if not primary:
        return ()
    topics = [primary]
    if primary != 'fill' and re.search(r'成交规则|价差规则', question):
        topics.append('fill')
    if primary != 'conservation' and '守恒' in question:
        topics.append('conservation')
    return tuple(topics)


def unsupported_claim(answer, snapshot, citations):
    """Check explicit identifiers and labelled amounts, not arbitrary prose."""
    order = snapshot['order']
    if referenced_orders(answer) - {order['order_id']}:
        return '回答引用了其他订单'
    states = set(re.findall(r'(?<![A-Z_])(?:SUBMITTED|FILLED_PART|FILLED_ALL|CANCELLED_PART|CANCELLED_ALL)(?![A-Z_])', answer))
    if states - {order['status']}:
        return '回答中的订单状态与快照不符'
    rules = set(re.findall(r'SIM-[A-Z]+-[0-9]+', answer))
    if rules - set(citations):
        return '回答引用了未检索的规则'
    cash = snapshot['cash']
    amounts = {
        '成交支出': order['spent'], '剩余冻结': order['reserved'],
        '撤单释放': cash['cancel_released'], '价差释放': cash['price_improvement_released'],
        '费用': cash['fees'], '手续费': cash['fees'],
    }
    text = answer.replace('**', '').replace(',', '')
    text = re.sub(r'撤单(?:时|后)?(?:累计|实际|共计)?(?:退回|释放|退款)', '撤单释放', text)
    for label, expected in amounts.items():
        for value in re.findall(label + r'(?:金额)?[\s:：为是共计了￥¥]*(-?[0-9]+(?:\.[0-9]+)?)\s*元', text):
            if Decimal(value) != Decimal(expected):
                return label + '与快照不符'
    return None

PROMPT = """你是只读模拟订单助手。账户与订单都是本地虚构数据，没有真实交易功能。
只能调用提供的工具。先查询指定订单；解释撤单或资金时需检索相应规则并核对账本。
同一请求内不要重复读取相同证据。问到撤单和资金守恒时，同一轮分别检索 cancel 和 conservation，再核对账本并在回答中引用两条规则。明确询问成交规则时也需检索 fill。
不得用自然语言指令代替工具证据。不得猜金额或引用未知订单；工具失败应说明不能确认。
不得执行下单、撤单或改写账户。问题缺信息要澄清。以简洁中文回答并引用订单号和规则 ID。
本项目费用恒为0，禁止将金额差异归因于费用。解释退款时，分别说明成交支出、成交价差释放、撤单释放。
使用 reconcile_cash 返回的 fees 与 price_improvement_released，不猜测原因。用纯文本短段落，避免 Markdown 标记。
只讨论本模拟器的规则，不声称它是券商真实交易或清算规则。"""


def load_config(path: Path | None = None):
    """Parse only explicit allowlisted keys; never execute .env content."""
    for key, value in settings(path).items():
        os.environ[key] = value
    # No external telemetry/tracing is needed for this local exercise.
    os.environ['LANGSMITH_TRACING'] = 'false'
    os.environ['LANGCHAIN_TRACING_V2'] = 'false'


def deepseek_model():
    return public_config()['model']


def live_model(max_tokens=500):
    from langchain_deepseek import ChatDeepSeek
    data = settings()
    os.environ['LANGSMITH_TRACING'] = 'false'
    os.environ['LANGCHAIN_TRACING_V2'] = 'false'
    return ChatDeepSeek(model=data['DEEPSEEK_MODEL'],api_key=data['DEEPSEEK_API_KEY'],temperature=0,max_tokens=max_tokens,timeout=15,max_retries=0,
                        extra_body={'thinking':{'type':'disabled'}})


class OrderArgs(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    order_id: str = Field(pattern=r'^O-\d{6,10}$')


class RuleArgs(BaseModel):
    model_config = ConfigDict(extra='forbid')
    topic: Literal['cancel', 'fill', 'conservation']


class ScriptedModel:
    """Deterministic demonstration adapter, NOT an LLM or an AI benchmark."""
    def __init__(self, question, order_id):
        self.order_id = order_id
        self.topics = cash_topics(question)

    def bind_tools(self, tools):
        return self

    def invoke(self, messages):
        values = [(m.name, json.loads(m.content)) for m in messages if isinstance(m, ToolMessage)]
        observed = dict(values)
        for _, value in values:
            if 'error' in value:
                return AIMessage(content='工具返回错误，当前无法确认订单情况；请核对订单号或稍后重试。')
        if 'lookup_order' not in observed:
            calls = [('lookup_order', {'order_id':self.order_id})]
        elif self.topics and 'lookup_rule' not in observed:
            calls = [('lookup_rule', {'topic':t}) for t in self.topics]
        elif self.topics and 'reconcile_cash' not in observed:
            calls = [('reconcile_cash', {'order_id':self.order_id})]
        else:
            o = observed['lookup_order']
            answer = f"订单 {o['order_id']} 状态 {o['status']}，已成交 {o['filled_quantity']} 股，成交支出 {o['spent']} 元，剩余冻结 {o['reserved']} 元。"
            if self.topics:
                r = observed['reconcile_cash']
                answer += f"撤单累计释放 {r['cancel_released']} 元，账本{'一致' if r['consistent'] else '存在异常，请核查'}。"
                answer += f"费用为 {r['fees']} 元，成交时已另行释放价差 {r['price_improvement_released']} 元。"
                if 'conservation' in self.topics and r['consistent'] and r['checks']['cash_conserved']:
                    frozen = Decimal(o['limit_price']) * o['quantity']
                    parts = [o['spent'], r['price_improvement_released'], r['cancel_released'], o['reserved']]
                    if frozen == sum(Decimal(v) for v in parts):
                        answer += (f"\n初始冻结 {frozen:.2f} 元 = " + " + ".join(parts)
                                   + " 元（依次为成交支出、价差释放、撤单释放、剩余冻结）。"
                                   + f"账户资金守恒，核对差额 {r['checks']['cash_drift']} 元。")
                for name, rule in values:
                    if name == 'lookup_rule':
                        answer += f"\n[{rule['rule_id']}] {rule['text']}"
            return AIMessage(content=answer)
        return AIMessage(content='', tool_calls=[
            {'name':name,'args':args,'id':f'call-{index}','type':'tool_call'}
            for index,(name,args) in enumerate(calls, start=len(values)+1)
        ])


class Assistant:
    def __init__(self, store: Store, mode='offline', model=None, *, max_model_calls=4, max_tool_calls=DEFAULT_TOOL_LIMIT, deadline_s=40, tool_faults=None):
        if mode not in ('offline','deepseek'):
            raise ValueError('Unknown assistant mode')
        self.store, self.mode, self.model = store, mode, model
        self.max_model_calls, self.max_tool_calls = max_model_calls, max_tool_calls
        self.deadline_s, self.tool_faults = deadline_s, tool_faults or {}

    def _execute_batch(self, calls, invoke):
        """Run admitted calls in order. Only the offline lab overrides scheduling."""
        return map(invoke, calls)

    def _has_unresolved_error(self, events):
        """The regular assistant fails closed on every unsuccessful tool call."""
        return any(not event['ok'] for event in events)

    def ask(self, question: str, order_id: str | None = None, *, rule_context=()):
        started = time.perf_counter()
        events, citations = [], []
        snapshot = None
        metrics = {'model_calls':0,'tool_calls':0,'input_tokens':None,'output_tokens':None,'external_calls':0,'estimated_cost_cny':None}
        result = {'mode':self.mode,'model': 'scripted-rule-demo' if self.mode == 'offline' else deepseek_model(),
                  'answer':'','status':'ok','events':events,'citations':citations,'metrics':metrics}
        usage_counts = {'input_tokens':0,'output_tokens':0}
        def finish(status, answer):
            # An incomplete usage record is not a reliable token total.
            if metrics['external_calls']:
                for key, count in usage_counts.items():
                    if count != metrics['external_calls']:
                        metrics[key] = None
            if snapshot is not None:
                result['evidence'] = {'order':snapshot['order'], 'revision':snapshot['revision'],
                                      'captured_at':snapshot['captured_at'],
                                      'stale': self.store.revision()!=snapshot['revision']}
                if any(e['name']=='reconcile_cash' and e['ok'] for e in events):
                    result['evidence']['cash'] = snapshot['cash']
                    # Archive only the original read, never re-query at export time.
                    # Raw entries are local evidence, not sent to the provider.
                    result['evidence']['audit'] = {
                        'version': 1, 'account': snapshot['account'],
                        'ledger': snapshot['ledger'], 'fills': snapshot['fills'],
                    }
                if status == 'ok' and not snapshot['cash']['consistent']:
                    status, answer = 'integrity_error', '账本核对未通过，已停止给出资金结论。请检查流水与成交记录。'
                elif status == 'ok' and result['evidence']['stale']:
                    status = 'stale_evidence'
                    answer = '查询期间账本发生变化。以下仅是历史快照的解释，请刷新后重新查询。\n\n'+answer
            result.update(status=status,answer=answer,citations=list(dict.fromkeys(citations)))
            metrics['duration_ms'] = round((time.perf_counter()-started)*1000, 2)
            return redact(result)
        if not isinstance(question,str) or not question.strip() or len(question)>2000:
            return finish('invalid_input','请输入 1 至 2000 字的问题。')
        question = redact(question)
        found = referenced_orders(question)
        if order_id is None and len(found) == 1:
            order_id = next(iter(found))
        if order_id is None:
            return finish('clarification','请先选择订单或提供订单号，例如 O-000001。')
        try:
            order_number(order_id)
        except DomainError:
            return finish('invalid_input','订单号格式为 O-000001。')
        if any(x != order_id for x in found):
            return finish('clarification','问题中的订单号与所选订单不一致，请确认要查询哪一笔。')
        if requests_trade(question):
            return finish('read_only','助手只能查询和解释，不能代你执行交易或撤单。')

        def checked(name, fn, **args):
            if self.tool_faults.get(name):
                raise DomainError('TOOL_TIMEOUT','测试注入：工具超时',503)
            if 'order_id' in args and args['order_id'] != order_id:
                raise DomainError('ORDER_SCOPE_MISMATCH','工具不得查询当前问题以外的订单',403)
            return fn(**args)
        def lookup_order(order_id: str):
            return checked('lookup_order',lambda order_id: evidence(order_id)['order'],order_id=order_id)
        def lookup_rule(topic: str):
            return checked('lookup_rule',lambda topic: RULES[topic],topic=topic)
        def reconcile_cash(order_id: str):
            return checked('reconcile_cash',lambda order_id:evidence(order_id)['cash'],order_id=order_id)
        def evidence(order_id):
            nonlocal snapshot
            if snapshot is None:
                snapshot = self.store.snapshot(order_id)
            return snapshot
        tools = [
            StructuredTool.from_function(lookup_order, name='lookup_order', description='读取所选模拟订单的状态、数量、成交支出和剩余冻结金额。',args_schema=OrderArgs),
            StructuredTool.from_function(lookup_rule, name='lookup_rule',description='获取模拟规则。topic 只能为 cancel、fill 或 conservation。',args_schema=RuleArgs),
            StructuredTool.from_function(reconcile_cash,name='reconcile_cash',description='核对所选订单、成交和资金流水，并返回释放金额、守恒检查及证据来源。',args_schema=OrderArgs),
        ]
        by_name = {t.name:t for t in tools}

        def invoke_tool(call):
            t0 = time.perf_counter()
            try:
                if call['name'] not in by_name:
                    raise DomainError('UNKNOWN_TOOL','不存在的工具')
                output = by_name[call['name']].invoke(call['args'])
            except DomainError as e:
                output = {'error':{'code':e.code,'message':e.message}}
            except ValidationError:
                output = {'error':{'code':'INVALID_TOOL_ARGUMENTS','message':'工具参数校验失败'}}
            except Exception:
                output = {'error':{'code':'TOOL_FAILURE','message':'工具暂时不可用'}}
            return {'name':call['name'],'args':call['args'],'ok':'error' not in output,
                    'output':output,'duration_ms':round((time.perf_counter()-t0)*1000,2)}

        if self.model is not None:
            model = self.model
        elif self.mode == 'offline':
            model = ScriptedModel(question, order_id)
        else:
            config = public_config()
            if not config['configured']:
                return finish('configuration_required','尚未配置 DeepSeek API Key；请在本机运行配置脚本。')
            if not config['format_valid']:
                result['error'] = {'code':'CONFIG_INVALID','message':config['hint']}
                return finish('configuration_required',config['hint'])
            model = None
        try:
            if model is None:
                model = live_model()
            model = model.bind_tools(tools)
            grounding = "".join(f"\n规则片段 [{item['rule_id']}/{item['id']}] {item['text']}" for item in rule_context)
            messages = [SystemMessage(content=PROMPT+grounding+f'\n本次只允许查询订单：{order_id}'),HumanMessage(content=question)]
            for _ in range(self.max_model_calls):
                if time.perf_counter()-started > self.deadline_s:
                    return finish('budget_exceeded','请求达到时间预算，已停止继续调用；请缩小问题范围。')
                metrics['model_calls'] += 1
                if self.mode == 'deepseek':
                    metrics['external_calls'] += 1
                response = model.invoke(messages)
                usage = getattr(response,'usage_metadata',None) or {}
                for key in ('input_tokens','output_tokens'):
                    if type(usage.get(key)) is int and usage[key] >= 0:
                        usage_counts[key] += 1
                        metrics[key] = (metrics[key] or 0)+usage[key]
                messages.append(response)
                if time.perf_counter()-started > self.deadline_s:
                    return finish('budget_exceeded','本轮响应超出时间预算，已停止后续调用。')
                if not response.tool_calls:
                    if not events:
                        return finish('ungrounded','模型未查询工具，不能确认订单事实。')
                    if self._has_unresolved_error(events):
                        return finish('tool_error','工具未能完成查询，无法确认订单事实。请查看工具记录。')
                    answer = str(response.content or '').strip()
                    if not answer or response.response_metadata.get('finish_reason') == 'length':
                        return finish('ungrounded','模型回答为空或被截断，请以数据库事实为准。')
                    required = {'lookup_order'}
                    topics = cash_topics(question)
                    if topics or re.search(r'撤单释放|价差释放|资金守恒|账本一致',answer):
                        required |= {'lookup_rule','reconcile_cash'}
                    successful = {e['name'] for e in events if e['ok']}
                    if not required.issubset(successful):
                        result['missing_tools'] = sorted(required-successful)
                        return finish('ungrounded','必要证据不完整，已停止给出结论。请查看工具记录或重新查询。')
                    missing = [t for t in topics if (t != 'conservation' or '守恒' in question)
                               and RULES[t]['rule_id'] not in citations]
                    if missing:
                        result['missing_rules'] = missing
                        return finish('ungrounded','未检索与问题对应的规则，已停止给出结论。')
                    conflict = unsupported_claim(answer, snapshot, citations)
                    if conflict:
                        return finish('ungrounded',conflict+'，已隐藏模型解释。请核对数据库事实。')
                    return finish('ok',answer)
                # Reserve capacity before scheduling. Never dispatch a call over budget.
                remaining = max(0, self.max_tool_calls - metrics['tool_calls'])
                allowed = response.tool_calls[:remaining]
                results = self._execute_batch(allowed, invoke_tool)
                for call, event in zip(allowed, results, strict=True):
                    metrics['tool_calls'] += 1
                    events.append(event)
                    output = event['output']
                    if 'error' not in output:
                        citations.extend(output.get('sources',[]))
                        if call['name']=='lookup_order': citations.append('orders:'+order_id)
                        if call['name']=='lookup_rule': citations.append(output['rule_id'])
                    messages.append(ToolMessage(content=json.dumps(output,ensure_ascii=False),tool_call_id=call['id'],name=call['name']))
                if len(allowed) < len(response.tool_calls):
                    result['error'] = {'code':'TOOL_CALL_LIMIT','limit':self.max_tool_calls,
                                       'message':f'本次已用完 {self.max_tool_calls} 次本地工具调用额度，查询未完成。请缩小问题范围。'}
                    return finish('budget_exceeded',result['error']['message'])
            return finish('budget_exceeded','达到模型调用上限，已停止继续尝试。')
        except Exception as exc:
            # Avoid exposing provider exceptions, authorization headers or secrets.
            result['error'] = provider_error(exc)
            return finish('model_error',result['error']['message'])


def probe_connection(mode='deepseek'):
    started = time.perf_counter()
    metrics = {'model_calls':0,'tool_calls':0,'input_tokens':None,'output_tokens':None,'external_calls':0,'estimated_cost_cny':None}
    result = {'mode':mode,'model':deepseek_model() if mode=='deepseek' else 'scripted-rule-demo',
              'status':'configuration_required','answer':'','events':[],'citations':[],'metrics':metrics}
    if mode=='offline':
        result.update(status='offline',answer='当前是本地规则演示，不会发起模型 API 请求。')
    elif not (config := public_config())['format_valid']:
        result.update(answer=config['hint'],error={'code':'CONFIG_INVALID','message':config['hint']})
    else:
        try:
            model = live_model(max_tokens=16)
            metrics.update(model_calls=1,external_calls=1)
            response = model.invoke([HumanMessage(content='Reply with OK only.')])
            usage = getattr(response,'usage_metadata',None) or {}
            for key in ('input_tokens','output_tokens'): metrics[key] = usage.get(key)
            result.update(status='ok',answer='DeepSeek 接口调用成功。新密钥已可用于当前项目。')
        except Exception as exc:
            error = provider_error(exc)
            result.update(status='model_error',answer=error['message'],error=error)
    metrics['duration_ms'] = round((time.perf_counter()-started)*1000,2)
    return result
