"""Local configuration and safe provider diagnostics. Never return credentials."""
from pathlib import Path
import os
import re

ROOT = Path(__file__).resolve().parents[1]
FIELDS = ('DEEPSEEK_API_KEY', 'DEEPSEEK_MODEL')


def settings(path=None):
    values = {key: os.getenv(key, '') for key in FIELDS}
    source = Path(path) if path is not None else ROOT / '.env'
    if source.is_file():
        for line in source.read_text(encoding='utf-8-sig').splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                key, value = line.split('=', 1)
                if key.strip() in FIELDS:
                    values[key.strip()] = value.strip().strip('\"\'')
    values['DEEPSEEK_MODEL'] = values['DEEPSEEK_MODEL'] or 'deepseek-flash'
    if values['DEEPSEEK_MODEL'] == 'deepseek-chat':
        values['DEEPSEEK_MODEL'] = 'deepseek-flash'
    return values


def public_config(path=None):
    data = settings(path)
    key = data['DEEPSEEK_API_KEY']
    valid = bool(re.fullmatch(r'sk-[A-Za-z0-9_-]+', key)) and key.count('sk-') == 1
    # A model name is not allowed to become a vehicle for leaking pasted keys.
    model = data['DEEPSEEK_MODEL']
    model_valid = bool(re.fullmatch(r'deepseek-[a-zA-Z0-9._-]{1,60}', model))
    return {'configured': bool(key), 'format_valid': valid and model_valid,
            'model': model if model_valid else 'invalid-model-name',
            'hint': '配置格式正常；点击连接检查验证接口。' if valid and model_valid else
                    '请运行配置模型.cmd，完整粘贴一次密钥；配置不会显示在网页上。'}


def provider_error(exc):
    status = getattr(exc, 'status_code', None)
    table = {
        401: ('AUTH_FAILED', '密钥认证失败。请在开放平台确认密钥有效，并重新运行配置模型.cmd。'),
        402: ('INSUFFICIENT_BALANCE', '模型账户余额不足。请在 DeepSeek 开放平台检查账户余额。'),
        429: ('PROVIDER_RATE_LIMIT', '模型服务限流，请稍后发起新的请求。'),
        400: ('PROVIDER_BAD_REQUEST', '模型请求参数不被接受，请检查模型名称及调用配置。'),
        422: ('PROVIDER_BAD_REQUEST', '模型请求参数不被接受，请检查模型名称及调用配置。'),
        408: ('PROVIDER_TIMEOUT', '模型请求超时，请检查网络后再试。'),
        504: ('PROVIDER_TIMEOUT', '模型请求超时，请检查网络后再试。'),
    }
    if status in table:
        code, message = table[status]
    elif isinstance(status, int) and status >= 500:
        code, message = 'PROVIDER_UNAVAILABLE', '模型服务暂时不可用，请稍后重试。'
    elif isinstance(exc, TimeoutError) or 'Timeout' in type(exc).__name__:
        code, message = 'PROVIDER_TIMEOUT', '模型请求超时，请检查网络后再试。'
    elif 'Connection' in type(exc).__name__:
        code, message = 'PROVIDER_CONNECTION', '无法连接模型服务，请检查本机网络或代理设置。'
    else:
        code, message = 'MODEL_FAILURE', '模型请求未完成，请检查连接状态；若持续失败，请保留请求编号。'
    return {'code': code, 'message': message, 'http_status': status if isinstance(status, int) else None}


def redact(value):
    """Protect history/export even when a user accidentally pastes a key in chat."""
    if isinstance(value, str):
        return re.sub(r'sk-[A-Za-z0-9_-]+', '[REDACTED]', value)
    if isinstance(value, list):
        return [redact(item) for item in value]
    if isinstance(value, dict):
        return {key: redact(item) for key, item in value.items()}
    return value
