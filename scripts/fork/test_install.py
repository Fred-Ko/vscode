#!/usr/bin/env python3
"""네트워크·관리자 권한 없이 실제 설치 스크립트의 실패 경로와 교체 동작을 검증합니다."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

INSTALLER = Path(__file__).with_name('install.sh').resolve()
REPOSITORY = 'https://github.com/Fred-Ko/vscode'
TAG = 'build-test-sha'


class InstallTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.payload = self.root / 'payload'
        self.payload.mkdir()
        app = self.payload / 'Code - OSS.app'
        (app / 'Contents/Resources/app/bin').mkdir(parents=True)
        (app / 'Contents/Info.plist').write_text('검증용 앱')
        (app / 'Contents/Resources/app/bin/code').write_text('검증용 명령')
        self.install_dir = self.root / 'Applications'
        self.command_dir = self.root / 'commands'
        self.log = self.root / 'commands.log'
        self.env = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ['PATH'],
                        FIXTURE_ROOT=str(self.root), CODE_OSS_INSTALL_DIR=str(self.install_dir),
                        CODE_OSS_BIN_DIR=str(self.command_dir), TEST_SYSTEM='Linux', TEST_ARCH='x86_64')
        for name in ['code-oss-macos-arm64.zip', 'code-oss-linux-x86_64.rpm']:
            (self.payload / name).write_bytes('다운로드한 릴리즈 파일'.encode())
        self.checksums()
        self.mock('curl', '''import os, pathlib, sys
r=pathlib.Path(os.environ['FIXTURE_ROOT']);args=sys.argv[1:]
url=next(x for x in args if x.startswith('https:'))
with (r/'commands.log').open('a') as f:f.write(url+'\\n')
if os.environ.get('FAIL_DOWNLOAD'):sys.exit(22)
if '--write-out' in args:print('https://github.com/Fred-Ko/vscode/releases/tag/build-test-sha',end='')
else:(pathlib.Path(args[args.index('--output')+1])).write_bytes((r/'payload'/url.rsplit('/',1)[-1]).read_bytes())
''')
        self.mock('uname', '''import os,sys
print(os.environ['TEST_SYSTEM' if sys.argv[1]=='-s' else 'TEST_ARCH'])
''')
        self.mock('id', 'print(0)\n')
        self.mock('ps', 'pass\n')
        self.mock('dnf', '''import os,pathlib,sys
r=pathlib.Path(os.environ['FIXTURE_ROOT'])
with (r/'commands.log').open('a') as f:f.write('dnf '+' '.join(sys.argv[1:])+'\\n')
''')
        self.mock('ditto', '''import os,pathlib,shutil,sys
r=pathlib.Path(os.environ['FIXTURE_ROOT']);shutil.copytree(r/'payload/Code - OSS.app',pathlib.Path(sys.argv[-1])/'Code - OSS.app')
''')
        self.mock('codesign', "import os,sys\nsys.exit(1 if os.environ.get('INVALID_SIGNATURE') else 0)\n")
        self.mock('mv', '''import os,sys,shutil,pathlib
source,dest=map(pathlib.Path,sys.argv[1:])
if os.environ.get('FAIL_REPLACEMENT') and source.name=='Code - OSS.app' and source.parent.name.startswith('.code-oss-install.'):sys.exit(1)
shutil.move(str(source),str(dest))
''')

    def mock(self, name, code):
        p = self.bin / name
        p.write_text('#!/usr/bin/env python3\n' + code)
        p.chmod(0o755)

    def checksums(self, corrupt=False):
        entries = []
        for name in ['code-oss-macos-arm64.zip', 'code-oss-linux-x86_64.rpm']:
            digest = '0' * 64 if corrupt else hashlib.sha256((self.payload / name).read_bytes()).hexdigest()
            entries.append(f'{digest}  {name}\n')
        (self.payload / 'SHA256SUMS').write_text(''.join(entries))

    def run_installer(self, *args):
        return subprocess.run(['sh', str(INSTALLER), *args], env=self.env, capture_output=True, text=True)

    def old_app(self):
        self.env.update(TEST_SYSTEM='Darwin', TEST_ARCH='arm64')
        target = self.install_dir / 'Code - OSS.app'
        target.mkdir(parents=True)
        (target / 'previous-version').write_text('보존할 기존 앱')
        return target

    def test_latest_resolves_one_tag_and_installs_rpm(self):
        result = self.run_installer()
        self.assertEqual(result.returncode, 0, result.stderr)
        log = self.log.read_text()
        self.assertIn(f'{REPOSITORY}/releases/latest\n', log)
        self.assertIn(f'{REPOSITORY}/releases/download/{TAG}/code-oss-linux-x86_64.rpm', log)
        self.assertIn(f'{REPOSITORY}/releases/download/{TAG}/SHA256SUMS', log)
        self.assertIn('dnf --assumeyes install ', log)

    def test_checksum_mismatch_never_installs(self):
        self.checksums(corrupt=True)
        result = self.run_installer('--version', TAG)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('dnf ', self.log.read_text())

    def test_download_failure_never_installs(self):
        self.env['FAIL_DOWNLOAD'] = '1'
        self.assertNotEqual(self.run_installer('--version', TAG).returncode, 0)
        self.assertNotIn('dnf ', self.log.read_text())

    def test_unsupported_architecture_never_downloads(self):
        self.env['TEST_ARCH'] = 'aarch64'
        self.assertNotEqual(self.run_installer().returncode, 0)
        self.assertFalse(self.log.exists())

    def test_macos_replaces_app_and_creates_cli_link(self):
        target = self.old_app()
        result = self.run_installer('--version', TAG)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((target / 'Contents/Info.plist').is_file())
        self.assertFalse((target / 'previous-version').exists())
        self.assertEqual((self.command_dir / 'code-oss').resolve(), (target / 'Contents/Resources/app/bin/code').resolve())
        self.assertFalse(list(self.install_dir.glob('.code-oss-install.*')))

    def test_invalid_macos_signature_preserves_existing_app(self):
        target = self.old_app()
        self.env['INVALID_SIGNATURE'] = '1'
        self.assertNotEqual(self.run_installer('--version', TAG).returncode, 0)
        self.assertTrue((target / 'previous-version').is_file())

    def test_failed_macos_replacement_restores_previous_app(self):
        target = self.old_app()
        self.env['FAIL_REPLACEMENT'] = '1'
        self.assertNotEqual(self.run_installer('--version', TAG).returncode, 0)
        self.assertTrue((target / 'previous-version').is_file())
        self.assertFalse(list(self.install_dir.glob('.code-oss-install.*')))

    def test_existing_cli_file_is_preserved(self):
        target = self.old_app()
        self.command_dir.mkdir()
        existing = self.command_dir / 'code-oss'
        existing.write_text('사용자의 기존 파일')
        self.assertNotEqual(self.run_installer('--version', TAG).returncode, 0)
        self.assertEqual(existing.read_text(), '사용자의 기존 파일')
        self.assertTrue((target / 'previous-version').is_file())


if __name__ == '__main__':
    unittest.main(verbosity=2)
