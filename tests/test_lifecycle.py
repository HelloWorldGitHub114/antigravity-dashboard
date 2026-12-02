import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('pulse_manager', ROOT / 'manage.py')
manager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(manager)

class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.local = self.home / 'AppData' / 'Local'
        self.plugin = self.home / '.gemini' / 'config' / 'plugins' / 'antigravity-dashboard'
        self.config = self.home / '.gemini' / 'config' / 'config.json'
        self.settings = self.local / 'AntigravityPulse' / 'settings.json'
        self.app = self.local / 'Programs' / 'antigravity' / 'resources' / 'app.asar'
        self.backups = self.local / 'AntigravityPulseBackups'
        self.context = patch.multiple(manager, HOME=self.home, LOCAL=self.local, PLUGIN=self.plugin,
                                      CONFIG=self.config, SETTINGS=self.settings, APP=self.app, BACKUPS=self.backups)
        self.context.start()
        self.addCleanup(self.context.stop)

    def test_panel_install_disable_enable_remove_preserves_other_settings(self):
        manager.atomic_json(self.config, {'other': {'keep': 1}, 'plugins': {'other-plugin': {'enabled': True}}})
        manager.install(panel_only=True)
        self.assertTrue((self.plugin / 'sidecars' / 'panel' / 'main.mjs').exists())
        manager.set_enabled(False)
        self.assertFalse(manager.json_read(self.settings)['enabled'])
        manager.set_enabled(True)
        self.assertTrue(manager.json_read(self.settings)['enabled'])
        manager.uninstall()
        self.assertFalse(self.plugin.exists())
        self.assertFalse(manager.json_read(self.settings)['enabled'])
        config = manager.json_read(self.config)
        self.assertEqual(config['other'], {'keep': 1})
        self.assertTrue(config['plugins']['other-plugin']['enabled'])

    def test_app_lifecycle_respects_active_update_and_recovery_journal(self):
        lock_spec=importlib.util.spec_from_file_location('test_update_lock', ROOT/'compat/update-lock.py')
        locks=importlib.util.module_from_spec(lock_spec);lock_spec.loader.exec_module(locks)
        with locks.lifecycle_lock(self.plugin):
            with self.assertRaises(FileExistsError):manager.install(panel_only=True)
            with self.assertRaises(FileExistsError):manager.uninstall()
        journal=self.plugin.parent/'.antigravity-dashboard-update-transaction/journal.json'
        journal.parent.mkdir();journal.write_text('{}')
        with self.assertRaisesRegex(RuntimeError,'recovery'):manager.install(panel_only=True)
        with self.assertRaisesRegex(RuntimeError,'recovery'):manager.uninstall()

    def test_other_plugin_is_not_overwritten_or_removed(self):
        self.plugin.mkdir(parents=True)
        manager.atomic_json(self.plugin / 'plugin.json', {'name': 'different'})
        with self.assertRaises(RuntimeError): manager.install(panel_only=True)
        with self.assertRaises(RuntimeError): manager.uninstall()
        self.assertEqual(manager.json_read(self.plugin / 'plugin.json')['name'], 'different')

    def test_uninstall_restores_only_the_exact_verified_archive(self):
        self.plugin.mkdir(parents=True)
        manager.atomic_json(self.plugin / 'plugin.json', {'name': 'antigravity-dashboard'})
        self.app.parent.mkdir(parents=True)
        self.app.write_bytes(b'patched-fixture')
        backup = self.backups / 'test-backup'
        backup.mkdir(parents=True)
        (backup / 'app.asar').write_bytes(b'original-fixture')
        manager.atomic_json(backup / 'patch.json', {'patchedSha256': hashlib.sha256(b'patched-fixture').hexdigest(),
                                                  'originalSha256': hashlib.sha256(b'original-fixture').hexdigest()})
        manager.uninstall()
        self.assertEqual(self.app.read_bytes(), b'original-fixture')
        self.assertTrue(backup.exists())

    def test_unknown_app_changes_block_uninstall_before_deleting_plugin(self):
        self.plugin.mkdir(parents=True)
        manager.atomic_json(self.plugin / 'plugin.json', {'name': 'antigravity-dashboard'})
        self.app.parent.mkdir(parents=True)
        changed = b'changed-by-another-application // AG_PULSE_INLINE_V1'
        self.app.write_bytes(changed)
        with self.assertRaises(Exception): manager.uninstall()
        self.assertTrue(self.plugin.exists())
        self.assertEqual(self.app.read_bytes(), changed)

    def test_default_install_and_upgrade_do_not_modify_the_application(self):
        self.app.parent.mkdir(parents=True)
        for archive in [b'future-host-build-without-legacy-patch', b'newer-host-build-after-auto-update']:
            self.app.write_bytes(archive)
            manager.install()
            self.assertEqual(self.app.read_bytes(), archive)
            self.assertEqual(manager.json_read(self.settings)['mode'], 'runtime')
            self.assertTrue(manager.json_read(self.settings)['inline'])
        self.assertTrue((self.plugin / 'compat' / 'runtime-ui.mjs').is_file())

    def test_switches_preserve_runtime_settings(self):
        manager.install(panel_only=True)
        manager.atomic_json(self.settings, {'enabled': True, 'inline': False, 'mode': 'runtime', 'custom': 123})
        manager.set_enabled(False)
        manager.set_enabled(True)
        self.assertEqual(manager.json_read(self.settings), {'enabled': True, 'inline': False, 'mode': 'runtime', 'custom': 123})

    def test_default_migration_refuses_unknown_legacy_edits_before_copying(self):
        self.app.parent.mkdir(parents=True)
        self.app.write_bytes(b'unknown-modifications // AG_PULSE_INLINE_V1')
        with self.assertRaises(RuntimeError): manager.install()
        self.assertFalse(self.plugin.exists())
        self.assertEqual(self.app.read_bytes(), b'unknown-modifications // AG_PULSE_INLINE_V1')

    def test_release_uses_allowlist_and_excludes_private_runtime_files(self):
        output = self.home / 'release.zip'
        manager.package(output)
        with zipfile.ZipFile(output) as bundle:
            names = bundle.namelist()
            self.assertIn('antigravity-dashboard/manage.py', names)
            self.assertIn('antigravity-dashboard/LICENSE', names)
            self.assertFalse(any(name.endswith(('.log', '.asar', '.pyc')) for name in names))
            self.assertFalse(any('/.git/' in name or '/__pycache__/' in name for name in names))
        self.assertTrue(output.with_suffix('.zip.sha256').exists())

    def test_history_and_sdk_records_are_excluded_even_if_inside_source(self):
        source = self.home / 'fixture-source'
        manager.atomic_json(source / 'plugin.json', {'version': 'test'})
        panel = source / 'sidecars' / 'panel'
        panel.mkdir(parents=True)
        (panel / 'main.mjs').write_text('// public runtime')
        manager.atomic_json(panel / 'data' / 'history-v1' / 'account' / 'conversation.json', {'private': 'statistics'})
        manager.atomic_json(panel / 'sdk' / 'private.json', {'private': 'host SDK'})
        output = self.home / 'private-exclusion.zip'
        with patch.multiple(manager, SOURCE=source, DIST_FILES=('plugin.json', 'sidecars')):
            manager.package(output)
        with zipfile.ZipFile(output) as bundle:
            self.assertEqual(set(bundle.namelist()), {'antigravity-dashboard/plugin.json', 'antigravity-dashboard/sidecars/panel/main.mjs'})

    def test_symmetric_pro_and_vertex_lifecycle(self):
        vp = manager.vertex_paths()
        vp['plugin'].parent.mkdir(parents=True)
        vp['data'].mkdir(parents=True)
        manager.atomic_json(vp['config'], {'other': {'keep': 2}, 'plugins': {'other-vertex': {'enabled': True}}})

        manager.install(panel_only=True)
        self.assertTrue((self.plugin / 'sidecars' / 'panel' / 'main.mjs').is_file())
        self.assertTrue((vp['plugin'] / 'sidecars' / 'panel' / 'main.mjs').is_file())
        self.assertTrue(manager.json_read(self.config)['plugins']['antigravity-dashboard']['enabled'])
        self.assertTrue(manager.json_read(vp['config'])['plugins']['antigravity-dashboard']['enabled'])
        self.assertTrue(manager.json_read(vp['settings'])['enabled'])

        both_on = manager.status()
        self.assertTrue(both_on['installed'])
        self.assertTrue(both_on['enabled'])
        self.assertTrue(both_on['vertex']['installed'])
        self.assertTrue(both_on['vertex']['enabled'])
        self.assertEqual(both_on['vertex']['pluginDirectory'], str(vp['plugin']))
        self.assertEqual(both_on['vertex']['integrationMode'], 'runtime')

        manager.set_enabled(False)
        self.assertFalse(manager.json_read(self.config)['plugins']['antigravity-dashboard']['enabled'])
        self.assertFalse(manager.json_read(self.settings)['enabled'])
        self.assertFalse(manager.json_read(vp['config'])['plugins']['antigravity-dashboard']['enabled'])
        self.assertFalse(manager.json_read(vp['settings'])['enabled'])
        self.assertFalse(manager.status()['vertex']['enabled'])

        manager.set_enabled(True)
        self.assertTrue(manager.json_read(self.config)['plugins']['antigravity-dashboard']['enabled'])
        self.assertTrue(manager.json_read(self.settings)['enabled'])
        self.assertTrue(manager.json_read(vp['config'])['plugins']['antigravity-dashboard']['enabled'])
        self.assertTrue(manager.json_read(vp['settings'])['enabled'])
        vertex_only_status = manager.status(instance='vertex')
        self.assertTrue(vertex_only_status['installed'])
        self.assertTrue(vertex_only_status['enabled'])
        self.assertEqual(vertex_only_status['pluginDirectory'], str(vp['plugin']))
        self.assertTrue(vertex_only_status['vertex']['enabled'])

        manager.uninstall()
        self.assertFalse(self.plugin.exists())
        self.assertFalse(vp['plugin'].exists())
        self.assertFalse(manager.json_read(self.settings)['enabled'])
        self.assertFalse(manager.json_read(vp['settings'])['enabled'])
        self.assertFalse(manager.json_read(vp['config'])['plugins']['antigravity-dashboard']['enabled'])
        self.assertEqual(manager.json_read(vp['config'])['other'], {'keep': 2})
        self.assertTrue(manager.json_read(vp['config'])['plugins']['other-vertex']['enabled'])

    def test_instance_targeted_lifecycle_and_local_accounts_deploy(self):
        source = self.home / 'fixture-source'
        for sub in ('assets', 'compat', 'sidecars/panel'):
            (source / sub).mkdir(parents=True)
        (source / 'compat' / 'update-lock.py').write_text((ROOT / 'compat' / 'update-lock.py').read_text(encoding='utf-8'), encoding='utf-8')
        (source / 'sidecars' / 'panel' / 'main.mjs').write_text('// panel')
        manager.atomic_json(source / 'plugin.json', {'name': 'antigravity-dashboard', 'version': '0.10.1'})
        manager.atomic_json(source / '.data' / 'usage-accounts.local.json', {'hash1': {'email': 'a@example.test', 'primary': True}})

        vp = manager.vertex_paths()
        vp['plugin'].parent.mkdir(parents=True)
        with patch.multiple(manager, SOURCE=source):
            manager.install(panel_only=True)
            self.assertEqual(manager.json_read(self.plugin / '.data' / 'usage-accounts.local.json')['hash1']['email'], 'a@example.test')
            self.assertEqual(manager.json_read(vp['plugin'] / '.data' / 'usage-accounts.local.json')['hash1']['email'], 'a@example.test')

        manager.set_enabled(False, instance='vertex')
        self.assertTrue(manager.json_read(self.config)['plugins']['antigravity-dashboard']['enabled'])
        self.assertFalse(manager.json_read(vp['config'])['plugins']['antigravity-dashboard']['enabled'])

        manager.uninstall(instance='vertex')
        self.assertTrue(self.plugin.exists())
        self.assertFalse(vp['plugin'].exists())

if __name__ == '__main__': unittest.main()
