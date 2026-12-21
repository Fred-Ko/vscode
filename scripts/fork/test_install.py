#!/usr/bin/env python3
"""네트워크·관리자 권한 없이 실제 설치 스크립트의 실패 경로와 교체 동작을 검증합니다."""
import hashlib
import fcntl
import os
import plistlib
from pathlib import Path
import pty
import select
import subprocess
import tempfile
import termios
import time
import unittest

INSTALLER = Path(__file__).with_name('install.sh').resolve()
REPOSITORY = 'https://github.com/Fred-Ko/vscode'
TAG = 'build-test-sha'


class InstallTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.system = self.root / 'System Applications'
        self.system.mkdir()
        self.installer = self.root / 'install.sh'
        # Sandbox the system Applications directory, including when the tests run on a Mac.
        installer = INSTALLER.read_text().replace('system_dir=/Applications', 'system_dir="$FIXTURE_ROOT/System Applications"')
        self.installer.write_text(installer.replace('/System/Library/CoreServices/', '$FIXTURE_ROOT/services/')
                                  .replace('/System/Library/Frameworks/CoreServices.framework/', '$FIXTURE_ROOT/services/'))
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        self.payload = self.root / 'payload'
        self.payload.mkdir()
        app = self.payload / 'VSKode.app'
        (app / 'Contents/Resources/app/bin').mkdir(parents=True)
        (app / 'Contents/Info.plist').write_text('검증용 앱')
        (app / 'Contents/Resources/app/bin/code').write_text('검증용 명령')
        (app / 'Contents/Resources/app/bin/code').chmod(0o755)
        self.install_dir = self.root / 'Applications'
        self.command_dir = self.root / 'commands'
        self.log = self.root / 'commands.log'
        self.env = dict(os.environ, HOME=str(self.root), XDG_CONFIG_HOME=str(self.root / '.config'), PATH=str(self.bin) + os.pathsep + os.environ['PATH'],
                        FIXTURE_ROOT=str(self.root), CODE_OSS_INSTALL_DIR=str(self.install_dir),
                        CODE_OSS_BIN_DIR=str(self.command_dir), TEST_SYSTEM='Linux', TEST_ARCH='x86_64')
        for name in ['vskode-macos-arm64.dmg', 'vskode-linux-x86_64.rpm']:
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
        self.mock('ps', '''import os,pathlib
r=pathlib.Path(os.environ['FIXTURE_ROOT'])
if os.environ.get('APP_RUNNING') and (os.environ.get('STAY_RUNNING') or not (r/'quit-requested').exists()):
    for pid in ['123', '456']:
        folder=os.environ.get('RUNNING_DIRECTORY',str(r/'Applications'))
        print(pid+' '+folder+'/VSKode.app/Contents/MacOS/VSKode '+os.environ.get('RUNNING_ARGS','--test'))
if os.environ.get('OTHER_APP_RUNNING'):
    print('789 /other/VSKode.app/Contents/MacOS/VSKode')
''')
        self.mock('osascript', '''import os,pathlib,sys
r=pathlib.Path(os.environ['FIXTURE_ROOT'])
with (r/'commands.log').open('a') as f:f.write('osascript '+' '.join(sys.argv[1:])+'\\n')
if 'com.apple.dock' in sys.stdin.read():
    with (r/'commands.log').open('a') as f:f.write('Dock '+' '.join(sys.argv[4:])+'\\n')
    if os.environ.get('DOCK_ERROR'):sys.exit(1)
    print(os.environ.get('DOCK_CHANGES','0'))
    sys.exit(0)
if os.environ.get('FAIL_QUIT'):sys.exit(1)
(r/'quit-requested').touch()
''')
        self.mock('sleep', 'pass\n')
        for command in ['open','killall']:
            self.mock(command, '''import os,sys,pathlib
r=pathlib.Path(os.environ['FIXTURE_ROOT'])
with (r/'commands.log').open('a') as f:f.write(pathlib.Path(sys.argv[0]).name+' '+' '.join(sys.argv[1:])+'\\n')
''')
        self.mock('plutil', '''import sys,pathlib
app=pathlib.Path(sys.argv[-1]).parent.parent
print('other.app' if (app/'foreign').exists() else 'dev.vskode.app')
''')
        self.mock('dnf', '''import os,pathlib,sys
r=pathlib.Path(os.environ['FIXTURE_ROOT'])
with (r/'commands.log').open('a') as f:f.write('dnf '+' '.join(sys.argv[1:])+'\\n')
''')
        self.mock('hdiutil', """import os,pathlib,sys
r=pathlib.Path(os.environ['FIXTURE_ROOT']);args=sys.argv[1:]
with (r/'commands.log').open('a') as f:f.write(args[0]+' DMG\\n')
if args[0]=='attach':
    mount=pathlib.Path(args[args.index('-mountpoint')+1])
    (mount/'VSKode.app').symlink_to(r/'payload/VSKode.app')
""")
        self.mock('ditto', """import os,pathlib,shutil,sys
r=pathlib.Path(os.environ['FIXTURE_ROOT']);args=sys.argv[1:]
if args[:2]==['-x','-k']:
    shutil.copytree(r/'payload/VSKode.app',pathlib.Path(args[-1])/'VSKode.app')
else:
    shutil.copytree(args[0],args[1])
""")
        self.mock('codesign', '''import os,sys,pathlib
app=pathlib.Path(sys.argv[-1])
if os.environ.get('INVALID_SIGNATURE') or ((app/'different-signer').exists() and '-R' in sys.argv):sys.exit(1)
''')
        self.mock('mv', '''import os,sys,shutil,pathlib
source,dest=map(pathlib.Path,sys.argv[1:])
if os.environ.get('FAIL_REPLACEMENT') and source.name=='VSKode.app' and source.parent.name.startswith('.vskode-install.'):sys.exit(1)
shutil.move(str(source),str(dest))
''')

    def mock(self, name, code):
        p = self.bin / name
        p.write_text('#!/usr/bin/env python3\n' + code)
        p.chmod(0o755)

    def checksums(self, corrupt=False):
        entries = []
        for name in ['vskode-macos-arm64.dmg', 'vskode-linux-x86_64.rpm']:
            digest = '0' * 64 if corrupt else hashlib.sha256((self.payload / name).read_bytes()).hexdigest()
            entries.append(f'{digest}  {name}\n')
        (self.payload / 'SHA256SUMS').write_text(''.join(entries))

    def run_installer(self, *args):
        return subprocess.run(['sh', str(self.installer), *args], env=self.env, capture_output=True,
                              text=True, start_new_session=True)

    def run_piped_installer(self, answer):
        """스크립트 표준 입력과 종료 확인에 쓰는 제어 터미널을 분리합니다."""
        master, slave = pty.openpty()

        def controlling_terminal():
            os.setsid()
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)

        process = subprocess.Popen(['sh','-s','--','--confirm-quit'], env=self.env, stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                   pass_fds=(slave,), preexec_fn=controlling_terminal)
        os.close(slave)
        try:
            process.stdin.write(self.installer.read_text())
            process.stdin.close()
            process.stdin = None
            prompt = b''
            deadline = time.monotonic() + 10
            while b'[y/N]' not in prompt and time.monotonic() < deadline:
                if select.select([master], [], [], 0.1)[0]:
                    prompt += os.read(master, 4096)
                if process.poll() is not None:
                    break
            self.assertIn(b'[y/N]', prompt)
            os.write(master, (answer + '\n').encode())
            streams = {process.stdout.fileno(): bytearray(), process.stderr.fileno(): bytearray()}
            remaining = set(streams)
            deadline = time.monotonic() + 60
            while remaining and time.monotonic() < deadline:
                for descriptor in select.select(list(remaining), [], [], 0.1)[0]:
                    data = os.read(descriptor, 4096)
                    if data:
                        streams[descriptor].extend(data)
                    else:
                        remaining.remove(descriptor)
            self.assertFalse(remaining, '설치 스크립트가 제한 시간 안에 완료되지 않았습니다.')
            # macOS에서는 제어 터미널을 해제한 뒤 세션 리더를 회수합니다.
            os.close(master)
            master = None
            process.wait(timeout=5)
            stdout = streams[process.stdout.fileno()].decode()
            stderr = streams[process.stderr.fileno()].decode()
            return subprocess.CompletedProcess(['sh'], process.returncode, stdout, stderr)
        finally:
            if master is not None:
                os.close(master)
            if process.poll() is None:
                process.kill()
                process.wait(timeout=5)
            process.stdout.close()
            process.stderr.close()

    def old_app(self):
        self.env.update(TEST_SYSTEM='Darwin', TEST_ARCH='arm64')
        target = self.install_dir / 'VSKode.app'
        self.stub_app(target)
        (target / 'previous-version').write_text('보존할 기존 앱')
        return target

    def stub_app(self, target):
        path = target / 'Contents/Resources/app/bin/code'
        path.parent.mkdir(parents=True)
        path.write_text('기존 명령')
        path.chmod(0o755)
        (target / 'Contents/Info.plist').write_text('기존 앱')

    def default_mac(self):
        self.env.update(TEST_SYSTEM='Darwin', TEST_ARCH='arm64')
        for key in ['CODE_OSS_INSTALL_DIR', 'VSKODE_INSTALL_DIR']:
            self.env.pop(key, None)

    def test_default_install_prefers_existing_home_location(self):
        target = self.old_app()
        self.default_mac()
        result = self.run_installer()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.system / 'VSKode.app').exists())
        self.assertEqual((self.command_dir / 'code').resolve(), target / 'Contents/Resources/app/bin/code')
        self.assertNotIn('open ', self.log.read_text())

    def test_system_install_repairs_old_link_without_creating_second_copy(self):
        self.default_mac()
        app = self.system / 'VSKode.app'
        self.stub_app(app)
        self.command_dir.mkdir()
        old = self.install_dir / 'VSKode.app/Contents/Resources/app/bin/code'
        (self.command_dir / 'code').symlink_to(old)
        self.env.update(APP_RUNNING='1', RUNNING_DIRECTORY=str(self.system), DOCK_CHANGES='1')
        result = self.run_installer()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.install_dir / 'VSKode.app').exists())
        self.assertEqual((self.command_dir / 'code').resolve(), app / 'Contents/Resources/app/bin/code')
        self.assertIn('killall -u 0 Dock', self.log.read_text())
        self.assertIn(f'open {app}', self.log.read_text())

    def test_two_copies_relaunch_once_and_keep_backup_and_finder_cli(self):
        old = self.old_app()
        self.default_mac()
        app = self.system / 'VSKode.app'
        self.stub_app(app)
        self.command_dir.mkdir()
        for name in ['code', 'code-oss']:
            (self.command_dir / name).symlink_to(old / 'Contents/Resources/app/bin/code')
        self.env.update(APP_RUNNING='1', DOCK_CHANGES='1')
        result = self.run_installer()
        self.assertEqual(result.returncode, 0, result.stderr)
        log = self.log.read_text()
        self.assertIn(f'osascript -l JavaScript - {app} {old} 123 456', log)
        self.assertIn(f'Dock {app} {old}', log)
        self.assertEqual(log.count('open '), 1)
        self.assertIn(f'open {app}', log)
        self.assertFalse(old.exists())
        backups = list((self.root / 'Library/Application Support/VSKode Backups').glob('*/VSKode.app.backup'))
        self.assertEqual(len(backups), 1)
        self.assertTrue((backups[0] / 'previous-version').is_file())
        finder = self.root / 'Library/Services/Open in VSKode.workflow/Contents/cli'
        for path in [self.command_dir / 'code', self.command_dir / 'code-oss', finder]:
            self.assertEqual(path.resolve(), app / 'Contents/Resources/app/bin/code')
        self.assertEqual(self.run_installer().returncode, 0)
        self.assertEqual(self.log.read_text().count('open '), 1)
        self.assertEqual(len(list(backups[0].parent.parent.iterdir())), 1)

    def test_unknown_duplicate_is_never_quit_or_moved(self):
        old = self.old_app()
        self.default_mac()
        app = self.system / 'VSKode.app'
        self.stub_app(app)
        (old / 'different-signer').touch()
        self.env['APP_RUNNING'] = '1'
        self.assertNotEqual(self.run_installer().returncode, 0)
        self.assertTrue((old / 'previous-version').exists())
        self.assertTrue(app.exists())
        self.assertNotIn('osascript ', self.log.read_text())

    def test_foreign_bundle_with_same_name_is_preserved(self):
        target = self.old_app()
        (target / 'foreign').touch()
        self.assertNotEqual(self.run_installer().returncode, 0)
        self.assertTrue((target / 'previous-version').exists())
        self.assertNotIn('osascript ', self.log.read_text())

    def test_isolated_window_is_not_terminated(self):
        target = self.old_app()
        self.env.update(APP_RUNNING='1', RUNNING_ARGS='--user-data-dir=/tmp/temporary')
        result = self.run_installer()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('별도 프로필', result.stderr)
        self.assertTrue((target / 'previous-version').exists())
        self.assertNotIn('osascript ', self.log.read_text())

    def test_failed_update_reopens_restored_application(self):
        target = self.old_app()
        self.env.update(APP_RUNNING='1', FAIL_REPLACEMENT='1')
        result = self.run_installer()
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((target / 'previous-version').is_file())
        self.assertIn(f'open {target}', self.log.read_text())

    def test_offline_dmg_uses_adjacent_signed_payload_without_network(self):
        self.default_mac()
        offline = self.payload / 'Install or Update VSKode.command'
        offline.write_text(self.installer.read_text())
        self.env['FAIL_DOWNLOAD'] = '1'
        result = subprocess.run(['sh', str(offline)], env=self.env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn('https:', self.log.read_text())
        self.assertNotIn('attach DMG', self.log.read_text())
        self.assertNotIn('killall ', self.log.read_text())
        self.assertTrue((self.system / 'VSKode.app/Contents/Info.plist').exists())
        self.assertFalse((self.install_dir / 'VSKode.app').exists())

    def test_offline_dmg_with_unexpected_signer_stops_before_quit(self):
        old = self.old_app()
        offline = self.payload / 'Install or Update VSKode.command'
        offline.write_text(self.installer.read_text())
        (self.payload / 'VSKode.app/different-signer').touch()
        self.env['APP_RUNNING'] = '1'
        result = subprocess.run(['sh', str(offline)], env=self.env, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / 'quit-requested').exists())
        self.assertTrue((old / 'previous-version').is_file())

    def test_latest_resolves_one_tag_and_installs_rpm(self):
        result = self.run_installer()
        self.assertEqual(result.returncode, 0, result.stderr)
        log = self.log.read_text()
        self.assertIn(f'{REPOSITORY}/releases/latest\n', log)
        self.assertIn(f'{REPOSITORY}/releases/download/{TAG}/vskode-linux-x86_64.rpm', log)
        self.assertIn(f'{REPOSITORY}/releases/download/{TAG}/SHA256SUMS', log)
        self.assertIn('dnf --assumeyes install ', log)

    def test_only_upgrade_fork_rpm(self):
        self.mock('rpm', '''import os,sys
print('vskode' if '-qp' in sys.argv else os.environ['PREVIOUS_VENDOR'],end='')
''')
        self.env['PREVIOUS_VENDOR'] = 'other'
        self.assertEqual(self.run_installer().returncode, 0)
        self.assertNotIn('swap', self.log.read_text())
        self.env['PREVIOUS_VENDOR'] = 'Fred-Ko'
        self.assertEqual(self.run_installer().returncode, 0)
        self.assertIn('dnf --assumeyes swap code-oss ', self.log.read_text())

    def test_legacy_release_asset(self):
        rpm = self.payload / 'vskode-linux-x86_64.rpm'
        rpm.rename(self.payload / 'code-oss-linux-x86_64.rpm')
        sums = self.payload / 'SHA256SUMS'
        sums.write_text(sums.read_text().replace('vskode-linux-', 'code-oss-linux-'))
        result = self.run_installer('--version', TAG)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('/code-oss-linux-x86_64.rpm', self.log.read_text())

    def test_macos_installs_dmg_and_detaches_it(self):
        self.env.update(TEST_SYSTEM='Darwin', TEST_ARCH='arm64')
        result = self.run_installer('--version', TAG)
        self.assertEqual(result.returncode, 0, result.stderr)
        log = self.log.read_text()
        self.assertIn('/vskode-macos-arm64.dmg', log)
        self.assertIn('attach DMG\n', log)
        self.assertIn('detach DMG\n', log)
        self.assertTrue((self.install_dir / 'VSKode.app/Contents/Info.plist').is_file())

    def test_macos_installs_older_zip_releases(self):
        self.env.update(TEST_SYSTEM='Darwin', TEST_ARCH='arm64')
        for asset in ['vskode-macos-arm64.zip', 'code-oss-macos-arm64.zip']:
            with self.subTest(asset=asset):
                dmg = 'vskode-macos-arm64.dmg'
                (self.payload / asset).write_bytes((self.payload / dmg).read_bytes())
                self.checksums()
                sums = self.payload / 'SHA256SUMS'
                sums.write_text(sums.read_text().replace(dmg, asset))
                result = self.run_installer('--version', TAG)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn('/'+asset, self.log.read_text())
        self.assertNotIn('attach DMG', self.log.read_text())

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

    def test_extension_homes_migrate_once_on_both_platforms(self):
        for system, arch in [('Linux', 'x86_64'), ('Darwin', 'arm64')]:
            with self.subTest(system=system):
                home = self.root / system
                self.env.update(HOME=str(home), TEST_SYSTEM=system, TEST_ARCH=arch)
                files = ['.vscode-oss/extensions/sample/package.json', '.vscode-oss/argv.json',
                         '.vscode-oss-shared/sharedStorage/state']
                for name in files:
                    source = home / name
                    source.parent.mkdir(parents=True, exist_ok=True)
                    source.write_text('original')
                for expected in ['original', 'updated']:
                    result = self.run_installer('--version', TAG)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    for name in files:
                        target = home / name.replace('.vscode-oss', '.vskode')
                        self.assertEqual(target.read_text(), expected)
                        self.assertEqual((home / name).read_text(), 'original')
                        target.write_text('updated')
                self.assertFalse(list(home.glob('.vskode-migration.*')))

    def test_finder_service_on_install_and_update(self):
        target = self.old_app()
        contents = self.root / 'Library/Services/Open in VSKode.workflow/Contents'
        for _ in range(2):
            result = self.run_installer('--version', TAG)
            self.assertEqual(result.returncode, 0, result.stderr)
            service = plistlib.loads((contents / 'Info.plist').read_bytes())['NSServices'][0]
            self.assertEqual(service['NSRequiredContext']['NSApplicationIdentifier'], 'com.apple.finder')
            workflow = plistlib.loads((contents / 'document.wflow').read_bytes())
            script = workflow['actions'][0]['action']['ActionParameters']['COMMAND_STRING']
            self.assertEqual((contents / 'cli').resolve(), (target / 'Contents/Resources/app/bin/code').resolve())
        cli = contents / 'cli'
        cli.unlink()
        cli.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\n')
        cli.chmod(0o755)
        folder = self.root / '한글 폴더'
        folder.mkdir()
        result = subprocess.run(['sh', '-c', script, 'service', str(folder), str(cli), str(target)],
                                env=self.env, check=True, capture_output=True, text=True)
        self.assertEqual(result.stdout.splitlines(), ['--new-window', str(folder), '--new-window', str(target)])

    def test_macos_migrates_legacy_install_and_profile(self):
        legacy = self.install_dir / 'Code - OSS.app'
        self.old_app().rename(legacy)
        root = self.root / 'Library/Application Support'
        old = root / 'Code - OSS/User'
        old.mkdir(parents=True)
        (old / 'keybindings.json').write_text('[]')
        self.command_dir.mkdir(exist_ok=True)
        cli = self.command_dir / 'code'
        cli.symlink_to(legacy / 'Contents/Resources/app/bin/code')
        result = self.run_installer('--version', TAG)
        self.assertEqual(result.returncode, 0, result.stderr)
        target = self.install_dir / 'VSKode.app'
        self.assertTrue((target / 'Contents/Info.plist').is_file())
        self.assertFalse(legacy.exists())
        self.assertEqual(cli.resolve(), (target / 'Contents/Resources/app/bin/code').resolve())
        keys = root / 'VSKode/User/keybindings.json'
        self.assertEqual(keys.read_text(), '[]')
        keys.write_text('updated')
        self.assertEqual(self.run_installer('--version', TAG).returncode, 0)
        self.assertEqual(keys.read_text(), 'updated')

    def test_macos_replaces_app_and_creates_cli_link(self):
        target = self.old_app()
        result = self.run_installer('--version', TAG)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((target / 'Contents/Info.plist').is_file())
        self.assertFalse((target / 'previous-version').exists())
        self.assertEqual((self.command_dir / 'code').resolve(), (target / 'Contents/Resources/app/bin/code').resolve())
        self.assertFalse((self.command_dir / 'code-oss').is_symlink())
        self.assertFalse((self.command_dir / 'vskode').is_symlink())
        self.assertFalse(list(self.install_dir.glob('.vskode-install.*')))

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
        self.assertFalse(list(self.install_dir.glob('.vskode-install.*')))

    def test_vskode_cli_uses_new_paths_and_preserves_other_commands(self):
        self.old_app()
        apps = self.root / 'new apps'
        commands = self.root / 'new commands'
        commands.mkdir()
        self.env.update(VSKODE_INSTALL_DIR=str(apps), VSKODE_BIN_DIR=str(commands))
        (commands / 'code').symlink_to(apps / 'Code - OSS.app/Contents/Resources/app/bin/code')
        (commands / 'code-oss').symlink_to(apps / 'Code - OSS.app/Contents/Resources/app/bin/code')
        result = self.run_installer('--version', TAG)
        self.assertEqual(result.returncode, 0, result.stderr)
        cli = apps / 'VSKode.app/Contents/Resources/app/bin/code'
        self.assertEqual((commands / 'code').resolve(), cli.resolve())
        self.assertEqual((commands / 'code-oss').resolve(), cli.resolve())
        self.assertFalse((commands / 'vskode').exists())
        self.assertNotIn('code-oss', result.stdout)

    def test_existing_unrelated_code_symlink_is_preserved(self):
        target = self.old_app()
        self.command_dir.mkdir()
        existing = self.command_dir / 'code'
        existing.symlink_to('/other/editor')
        self.assertNotEqual(self.run_installer('--version', TAG).returncode, 0)
        self.assertEqual(os.readlink(existing), '/other/editor')
        self.assertTrue((target / 'previous-version').is_file())

    def test_existing_cli_file_is_preserved(self):
        target = self.old_app()
        self.command_dir.mkdir()
        existing = self.command_dir / 'code'
        existing.write_text('사용자의 기존 파일')
        self.assertNotEqual(self.run_installer('--version', TAG).returncode, 0)
        self.assertEqual(existing.read_text(), '사용자의 기존 파일')
        self.assertTrue((target / 'previous-version').is_file())

    def test_piped_installer_confirms_quit_on_tty_and_replaces_app(self):
        target = self.old_app()
        self.env.update(APP_RUNNING='1', OTHER_APP_RUNNING='1')
        result = self.run_piped_installer('y')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f'osascript -l JavaScript - {target}  123 456\n', self.log.read_text())
        self.assertIn(f'open {target}\n', self.log.read_text())
        self.assertTrue((target / 'Contents/Info.plist').is_file())
        self.assertFalse((target / 'previous-version').exists())

    def test_declining_quit_preserves_the_app(self):
        for answer in ['', 'n']:
            with self.subTest(answer=answer):
                target = self.old_app() if not self.install_dir.exists() else self.install_dir / 'VSKode.app'
                self.env['APP_RUNNING'] = '1'
                result = self.run_piped_installer(answer)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn('설치를 취소했습니다.', result.stdout)
                self.assertTrue((target / 'previous-version').is_file())
                self.assertNotIn('osascript ', self.log.read_text())
                self.assertFalse(list(self.install_dir.glob('.vskode-install.*')))

    def test_explicit_quit_confirmation_without_tty_does_not_close_the_app(self):
        target = self.old_app()
        self.env['APP_RUNNING'] = '1'
        result = self.run_installer('--version', TAG, '--confirm-quit')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('종료 여부를 확인할 터미널이 없습니다.', result.stderr)
        self.assertTrue((target / 'previous-version').is_file())
        self.assertNotIn('osascript ', self.log.read_text())

    def test_quit_failure_preserves_the_app(self):
        target = self.old_app()
        self.env.update(APP_RUNNING='1', FAIL_QUIT='1')
        result = self.run_piped_installer('yes')
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((target / 'previous-version').is_file())

    def test_cancelled_or_delayed_app_quit_never_forces_replacement(self):
        target = self.old_app()
        self.env.update(APP_RUNNING='1', STAY_RUNNING='1')
        result = self.run_piped_installer('y')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('앱 종료가 완료되지 않았습니다.', result.stderr)
        self.assertTrue((target / 'previous-version').is_file())

    def test_other_app_does_not_trigger_quit(self):
        self.old_app()
        self.env['OTHER_APP_RUNNING'] = '1'
        result = self.run_installer('--version', TAG)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.root / 'quit-requested').exists())
        self.assertNotIn('open ', self.log.read_text())

    def test_invalid_download_never_requests_quit(self):
        target = self.old_app()
        self.env.update(APP_RUNNING='1', INVALID_SIGNATURE='1')
        result = self.run_installer('--version', TAG)
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((target / 'previous-version').is_file())
        self.assertNotIn('osascript ', self.log.read_text())


if __name__ == '__main__':
    unittest.main(verbosity=2)
