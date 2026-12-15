from pathlib import Path
from collections import Counter
from datetime import datetime, timezone, timedelta
import hashlib
import importlib.metadata
import json
import sys
import xml.etree.ElementTree as ET

ROOT=Path(__file__).resolve().parents[1]


def read(path): return json.loads((ROOT/path).read_text(encoding='utf-8-sig'))


def usage(report):
    totals={'calls':0,'input_tokens':0,'output_tokens':0}
    if 'results' in report:
        records=[]
        for item in report['results']:
            records.append(dict(item['result']['metrics'],calls=item['result']['metrics']['external_calls']))
            b=item.get('baseline',{})
            if b.get('mode')=='deepseek':records.append(dict(b,calls=b.get('model_calls',0)))
    else:
        m=report['response']['metrics'];records=[dict(m,calls=m['external_calls'])]
    for record in records:
        for key in totals: totals[key]+=record.get(key,0) or 0
    return totals


def main():
    tree=ET.parse(ROOT/'artifacts/pytest-results.xml').getroot()
    tests=list(tree.iter('testcase'))
    failed=sum(any(t.find(tag) is not None for tag in ('failure','error')) for t in tests)
    skipped=sum(t.find('skipped') is not None for t in tests)
    assert failed==0 and skipped==0
    groups=Counter(t.attrib['classname'] for t in tests)
    live=read('artifacts/evaluation-deepseek/report.json')
    offline=read('artifacts/evaluation-offline/report.json')
    browser=read('artifacts/live-browser/result.json')
    bug=read('artifacts/bug-experiment/summary.json')
    assert live['passed']==live['cases']==4 and browser['passed']
    assert not bug['before']['passed'] and bug['after']['passed']
    initial_live=read('artifacts/initial-validation/live-browser/result.json')
    assert '含费用/成交价差异' in initial_live['response']['answer']
    review={'initial_automatic_checks_passed':True,'initial_content_review_passed':False,
            'finding':'The original live-browser answer attributed the price difference to fees although the simulator has zero fees.',
            'repair':'Return fees=0 and price_improvement_released=8 as structured tool evidence; specify zero-fee assumptions in prompt/rules; expand acceptance checks.',
            'final_content_review':'Verified zero fees, 8 price improvement, 600 cancellation release, and 392 spent in the final response.',
            'scope':'A targeted regression check, not proof that arbitrary future model answers are correct.'}
    (ROOT/'artifacts/initial-validation/content-review.json').write_text(json.dumps(review,ensure_ascii=False,indent=2),encoding='utf-8')
    assert '8' in browser['response']['answer'] and '600' in browser['response']['answer']
    current=Counter(usage(live));current.update(usage(browser))
    total=Counter(current)
    total.update(usage(read('artifacts/initial-validation/evaluation-deepseek/report.json')))
    total.update(usage(initial_live))
    versions={name:importlib.metadata.version(name) for name in ['langchain','langchain-core','langchain-deepseek','playwright','pytest','pydantic']}
    summary={'generated_at':datetime.now(timezone(timedelta(hours=8))).isoformat(),
        'pytest':{'total':len(tests),'passed':len(tests)-failed-skipped,'failed':failed,'skipped':skipped,'groups':dict(groups)},
        'offline_acceptance':{'passed':offline['passed'],'cases':offline['cases'],'llm':False},
        'deepseek_acceptance':{'passed':live['passed'],'cases':live['cases'],'real_model_questions':3,'preflight_clarifications':1,'model':live['model']},
        'live_browser_passed':browser['passed'],'bug_detected_then_fixed':True,
        'current_validation_api_usage':dict(current),'cumulative_api_usage_including_initial_round':dict(total),
        'actual_billed_cost':None,'python':sys.version.split()[0],'versions':versions}
    (ROOT/'artifacts/verification-summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
    comparison=[]
    for item in live['results']:
        b=item.get('baseline')
        if not b:continue
        m=item['result']['metrics']
        comparison.append(f"| {item['case']['id']} | {m['model_calls']} | {m['tool_calls']} | {m['duration_ms']:.2f} | {(m['input_tokens'] or 0)+(m['output_tokens'] or 0)} | {b['model_calls']} | {b['duration_ms']:.2f} | {(b['input_tokens'] or 0)+(b['output_tokens'] or 0)} |")
    lines=[
        '# Order Lab 实测验证报告','',f"生成时间：{summary['generated_at']}。本报告由实际运行记录汇总；代码与验证由 Codex 在本机辅助完成。",'',
        '## 已完成范围','',
        'Python / SQLite 模拟订单与资金流水、Decimal 金额校验、事务和幂等、LangChain 三类只读工具、DeepSeek 接入、响应式网页、自动化测试及故障注入。没有连接真实券商或真实账户。','',
        '## 最终验证结果','',
        '| 验证项 | 结果 | 原始证据 |','| --- | --- | --- |',
        f"| pytest 自动化测试 | {len(tests)} 通过，0 失败，0 跳过 | [JUnit XML](../artifacts/pytest-results.xml) |",
        '| 领域／账本 | '+str(groups['tests.test_domain'])+' 项，含真实双线程并发与回滚 | tests/test_domain.py |',
        '| Agent 控制与异常 | '+str(groups['tests.test_agent'])+' 项，使用可控测试适配器 | tests/test_agent.py |',
        '| HTTP 接口 | '+str(groups['tests.test_http'])+' 项 | tests/test_http.py |',
        '| 离线浏览器 | '+str(groups['tests.test_browser'])+' 项，实际页面、接口及 SQLite | [截图和 Trace](../artifacts/browser/) |',
        '| 离线工具验收 | 4/4；规则适配器，不是 LLM 指标 | [记录](../artifacts/evaluation-offline/report.json) |',
        '| DeepSeek 模式验收 | 4/4，其中 3 题真实调用模型、1 题前置澄清 | [完整问答和工具轨迹](../artifacts/evaluation-deepseek/report.json) |',
        '| 真实模型网页联调 | 通过，另存桌面／手机截图与 Trace | [记录](../artifacts/live-browser/result.json) |','',
        '4 个手工验收题不是独立大规模测试集，不据此声称模型准确率为 100%。浏览器联调属于额外验证，与 pytest 中的离线浏览器用例分开记录。','',
        '## 可复现的资金缺陷','',
        '| 版本 | 预期可用资金 | 实际可用资金 | 守恒差额 | 同一验收 |','| --- | ---: | ---: | ---: | --- |',
        '| 注入错误版 | 9608.00 | 10008.00 | +400.00 | 失败，成功暴露缺陷 |',
        '| 修正版 | 9608.00 | 9608.00 | 0.00 | 通过，重复撤单无重复释放 |','',
        '根因是按原委托冻结金额释放资金，而非按当前剩余冻结金额。修正版按剩余冻结金额在事务中更新账户、订单和流水，并执行提交前守恒检查。错误版为故障注入，刻意关闭了正常守恒保护；它不是历史生产事故。',
        '[实验汇总](../artifacts/bug-experiment/summary.json)保留了原始断言错误；错误版和修正版各自包含截图、Trace、HTTP 状态及独立 SQL 查询。','',
        '## 真实模型回答中发现的问题','',
        '第一次网页回答的金额正确，却出现“含费用/成交价差异”的归因。模拟器不计费用，原自动检查只核对金额和工具调用，因此漏掉了这处问题。原结果保留在 [首次回答](../artifacts/initial-validation/live-browser/result.json)，其 passed 字段仅代表当时的自动检查通过，内容复核并未通过。','',
        '修正时在工具返回中补充 fees=0.00 和 price_improvement_released=8.00，说明价差已在成交时释放，并增加费用与价差验收条件。随后重新执行真实模型问答和网页联调；最终回答已区分 392 元成交支出、8 元价差释放和 600 元撤单释放。这个定向回归不能保证任意未来回答都无幻觉。','',
        '## Agent 与固定流程对照','',
        '同一模型、同一订单数据。基线固定读取三类证据后单轮生成，Agent 自行选择工具。仅下表两题、单次测量；网络、缓存和输出长度会影响结果。','',
        '| 题目 | Agent 模型轮数 | 工具调用 | 耗时/ms | 输入+输出tokens | 基线轮数 | 基线耗时/ms | 基线tokens |',
        '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',*comparison,'',
        '本次简单查询中，固定流程用更少的模型轮数。不能把 Agent 写成必然更快或更省成本，也没有用小样本外推生产性能。','',
        '## API 用量','',
        f"最终验收和网页联调共 {current['calls']} 次 API 调用，输入 {current['input_tokens']}、输出 {current['output_tokens']} tokens。",
        f"包含首次排错轮次，本轮累计 {total['calls']} 次 API 调用，输入 {total['input_tokens']}、输出 {total['output_tokens']} tokens。",
        '用量来自响应记录，未核对提供商实际账单，不填写人民币成本或降本比例。离线测试未调用模型 API。','',
        '## 复现环境与限制','',f"Python {summary['python']}；依赖："+'，'.join(f'{k} {v}' for k,v in versions.items())+'。完整版本见 requirements.lock.txt。',
        '浏览器为本机 Microsoft Edge 无头运行；服务仅绑定 127.0.0.1，测试后关闭。单账户、买入限价委托、合成数据；尚无真实券商接入、生产部署、压力测试或大规模独立模型评测。',
        '数据库校验保证的是本简化规则内的状态与资金一致性，不证明真实交易系统、金融法规或各市场规则的完备性。','',
        '源码与测试文件的 SHA-256 见 [source-manifest.json](../artifacts/source-manifest.json)。密钥、虚拟环境与运行数据库不进入交付压缩包。'
    ]
    (ROOT/'docs').mkdir(exist_ok=True)
    (ROOT/'docs/验证报告.md').write_text('\n'.join(lines)+'\n',encoding='utf-8')
    manifest={str(p.relative_to(ROOT)).replace('\\','/'):hashlib.sha256(p.read_bytes()).hexdigest()
              for folder in ('orderlab','tests','tools','web') for p in (ROOT/folder).rglob('*')
              if p.is_file() and '__pycache__' not in p.parts}
    (ROOT/'artifacts/source-manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(summary,ensure_ascii=False,indent=2))


if __name__=='__main__':main()
