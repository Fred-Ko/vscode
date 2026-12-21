#!/usr/bin/env python3
"""격리된 Zsh에서 테마와 Codex 별칭을 함께 사용하는 세션 분기를 검증합니다."""
import json
import os
from pathlib import Path
import pty
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'src/vs/workbench/contrib/terminal/common/scripts/shellIntegration-rc.zsh'
SESSION = '62ed3981-8c0b-4076-979a-4a65d14fbc7d'


@unittest.skipUnless(shutil.which('zsh'), 'Zsh가 필요합니다.')
class SessionForkZshTest(unittest.TestCase):
    def launch(self, installed=True, custom=False):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            user = home / 'profile'
            user.mkdir()
            # Powerlevel10k takes over shell integration while the user's .zshrc is being sourced.
            setup = "unset VSCODE_SHELL_INTEGRATION\nalias cdx='codex --yolo'\n"
            if custom:
                setup += 'function codex() { print custom > "$HOME/result"; }\n'
            (user / '.zshrc').write_text(setup)
            if installed:
                (home / '.codex').mkdir()
                (home / '.codex/hooks.json').write_text(json.dumps({
                    'hooks': {'SessionStart': [{'hooks': [{'type': 'command', 'command': ': # vskode-session-start-codex-v1'}]}]}
                }))
            stub = home / 'codex'
            stub.write_text('#!/bin/sh\nif [ "$1" = --help ]; then echo --no-daemon; else printf "%s\\n" "$@" > "$HOME/result"; fi\n')
            stub.chmod(0o700)
            env = dict(HOME=tmp, PATH=tmp + ':/usr/bin:/bin', USER_ZDOTDIR=str(user), ZDOTDIR=tmp,
                       VSCODE_INJECTION='1', VSKODE_TERMINAL_ID='test', TERM='xterm-256color')
            master, slave = pty.openpty()
            try:
                result = subprocess.run([shutil.which('zsh'), '-dic', '. "$1"; eval "cdx resume $2"', 'test', str(SCRIPT), SESSION],
                                        cwd=tmp, env=env, stdin=slave, stdout=slave, stderr=subprocess.PIPE,
                                        timeout=10, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
            finally:
                os.close(slave)
                os.close(master)
            return (home / 'result').read_text().splitlines()

    def test_theme_keeps_session_mapping(self):
        self.assertEqual(self.launch(), ['--no-daemon', '--yolo', 'resume', SESSION])

    def test_opt_out_keeps_original_command(self):
        self.assertEqual(self.launch(installed=False), ['--yolo', 'resume', SESSION])

    def test_custom_function_keeps_priority(self):
        self.assertEqual(self.launch(custom=True), ['custom'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
