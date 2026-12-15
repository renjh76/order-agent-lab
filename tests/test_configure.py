"""Regression for hidden-input repeated pastes; use synthetic credentials only."""
import pytest
from tools.configure import save_config


@pytest.mark.parametrize('invalid', [
    'sk-test-only-not-a-real-secret' * 5,
    'sk-test-one' + 'sk-' + 'sk-test-two',
    'sk-test value',
])
def test_invalid_paste_does_not_overwrite_existing_config(tmp_path, invalid):
    target = tmp_path / '.env'
    previous = 'DEEPSEEK_API_KEY=sk-previous-test-only\n'
    target.write_text(previous, encoding='utf-8')
    with pytest.raises(ValueError) as exc:
        save_config(invalid, target)
    assert target.read_text(encoding='utf-8') == previous
    assert invalid not in str(exc.value)


def test_single_paste_replaces_config_without_exposing_key(tmp_path, capsys):
    target = tmp_path / '.env'
    key = 'sk-test-only-not-a-real-secret'
    save_config(key, target)
    assert target.read_text(encoding='utf-8') == (
        f'DEEPSEEK_API_KEY={key}\nDEEPSEEK_MODEL=deepseek-flash\n'
    )
    assert key not in capsys.readouterr().out


def test_failed_atomic_replace_preserves_old_key_and_removes_temp(tmp_path,monkeypatch):
    import tools.configure as config
    target=tmp_path/'.env'
    target.write_text('DEEPSEEK_API_KEY=sk-old-test\n',encoding='utf-8')
    def fail(*args):raise OSError('Simulated replace failure')
    monkeypatch.setattr(config.os,'replace',fail)
    with pytest.raises(OSError):save_config('sk-new-test',target)
    assert target.read_text(encoding='utf-8')=='DEEPSEEK_API_KEY=sk-old-test\n'
    assert list(tmp_path.glob('.env-*.tmp'))==[]
