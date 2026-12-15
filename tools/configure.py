"""Run interactively in the user's terminal. Never echoes the key."""
from pathlib import Path
from getpass import getpass
import re
import os
import tempfile


def save_config(raw_key: str, dest: Path):
    """Reject accidental repeated pastes before replacing the local secret file."""
    key = raw_key.strip()
    if key.count('sk-') > 1:
        raise ValueError('Multiple key prefixes detected. Paste the key ONCE. Nothing saved.')
    if not re.fullmatch(r'sk-[A-Za-z0-9_-]+', key):
        raise ValueError('Enter one complete DeepSeek key, without quotes or spaces. Nothing saved.')
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode='w',encoding='utf-8',dir=dest.parent,
                                         prefix='.env-',suffix='.tmp',delete=False) as out:
            temporary = Path(out.name)
            out.write('DEEPSEEK_API_KEY='+key+'\nDEEPSEEK_MODEL=deepseek-flash\n')
            out.flush(); os.fsync(out.fileno())
        os.replace(temporary,dest)
    finally:
        if temporary is not None: temporary.unlink(missing_ok=True)

if __name__ == '__main__':
    print('Paste the key ONCE, then press Enter. Hidden input shows no characters or stars.')
    dest = Path(__file__).resolve().parents[1] / '.env'
    try:
        save_config(getpass('DeepSeek API Key (hidden input): '), dest)
    except ValueError as exc:
        raise SystemExit(str(exc))
    except (KeyboardInterrupt, EOFError):
        raise SystemExit('\nCancelled. Nothing saved.')
    print('Saved to project .env. The key is excluded by .gitignore. Do not share this file.')
    print('Local save only. The next request loads this configuration. Use Check Connection in the demo.')
