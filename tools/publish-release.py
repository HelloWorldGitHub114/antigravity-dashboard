"""Publish a checked package, including a previously withdrawn draft release."""
import hashlib
import json
import os
from pathlib import Path
import urllib.parse
import urllib.request
import zipfile


RELEASE_NATIVE_PLATFORMS = ('win32-x64', 'darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64')
RELEASE_NATIVE_ADDONS = tuple(f'sidecars/panel/pulse-accel.{tag}.node' for tag in RELEASE_NATIVE_PLATFORMS)
RELEASE_NATIVE_CLI_BINS = tuple(
    f"cli/bin/ag-pulse-statusline.{tag}{'.exe' if tag.startswith('win32-') else ''}"
    for tag in RELEASE_NATIVE_PLATFORMS
)


def checked_assets(root, tag, require_native=None):
    if require_native is None:
        require_native = os.environ.get('AG_PULSE_REQUIRE_NATIVE') == '1'
    version = json.loads((root / 'plugin.json').read_text(encoding='utf-8'))['version']
    if tag != f'v{version}':
        raise ValueError('Tag and plugin version differ')
    bundle = root / 'dist' / f'antigravity-dashboard-{version}.zip'
    checksum = bundle.with_suffix('.zip.sha256')
    if checksum.read_text(encoding='utf-8').split() != [hashlib.sha256(bundle.read_bytes()).hexdigest(), bundle.name]:
        raise ValueError('Package checksum mismatch')
    with zipfile.ZipFile(bundle) as archive:
        prefix = 'antigravity-dashboard/'
        manifest = json.loads(archive.read(prefix + 'plugin.json'))
        if manifest['version'] != version:
            raise ValueError('Packaged version differs')
        for required in ['mcp_config.json', 'mcp/server.mjs', 'mcp/apps/usage.html', 'ide/package.json', 'ide/manage.mjs', 'ide/manage.py', 'ide/package.mjs', 'ide/package.py', 'ide/README.md']:
            archive.getinfo(prefix + required)
        for required in ['compat/usage-ui.cjs', 'sidecars/panel/rate-quality.mjs', 'sidecars/panel/usage.mjs']:
            archive.getinfo(prefix + required)
        archive.getinfo(prefix + 'sidecars/panel/panel-source.mjs')
        archive.getinfo(prefix + 'sidecars/panel/trajectory-json.mjs')
        archive.getinfo(prefix + 'sidecars/panel/trajectory-reader.mjs')
        archive.getinfo(prefix + 'sidecars/panel/transcript.mjs')
        for required in ['compat/update-ui.cjs', 'compat/update-worker.py', 'compat/update-lock.py',
                         'sidecars/panel/updater.mjs', 'sidecars/panel/local-conversations.mjs', 'docs/UPDATES.md']:
            archive.getinfo(prefix + required)
        for required in ['install.sh', 'uninstall.sh', 'install.ps1', 'uninstall.ps1', 'manage.mjs', 'compat/runtime-ui.mjs', 'compat/theme.cjs', 'compat/host-theme.mjs', 'compat/preferences.mjs', 'compat/sidecar-owner.mjs', 'sidecars/panel/context.mjs', 'cli/statusline.mjs', 'cli/metrics.mjs', 'cli/render.mjs', 'cli/lifecycle.py', 'docs/CLI.md', 'docs/assets/cli-conversation.png', 'docs/assets/cli-conversation-zh.png']:
            archive.getinfo(prefix + required)
        if require_native:
            for required in RELEASE_NATIVE_ADDONS + RELEASE_NATIVE_CLI_BINS:
                archive.getinfo(prefix + required)
    ide_version = json.loads((root / 'ide/package.json').read_text(encoding='utf-8'))['version']
    if ide_version != version:
        raise ValueError('IDE and desktop versions differ')
    ide = root / 'dist' / f'antigravity-dashboard-ide-{version}.vsix'
    ide_checksum = ide.with_suffix('.vsix.sha256')
    if ide_checksum.read_text(encoding='utf-8').split() != [hashlib.sha256(ide.read_bytes()).hexdigest(), ide.name]:
        raise ValueError('IDE package checksum mismatch')
    with zipfile.ZipFile(ide) as archive:
        package = json.loads(archive.read('extension/package.json'))
        if package['version'] != version or package['name'] != 'antigravity-dashboard-ide' or package.get('publisher') != 'HelloWorldGitHub114':
            raise ValueError('Packaged IDE identity/version differs')
        for name in ['extension/ide/extension.cjs', 'extension/ide/host.cjs', 'extension/ide/main.mjs',
                     'extension/ide/surface.cjs', 'extension/ide/manage.mjs', 'extension/ide/manage.py', 'extension/compat/inline-widget.cjs',
                     'extension/README.md', 'extension/LICENSE']:
            archive.getinfo(name)
        for name in ['compat/usage-ui.cjs', 'sidecars/panel/rate-quality.mjs', 'sidecars/panel/usage.mjs']:
            archive.getinfo('extension/' + name)
        archive.getinfo('extension/sidecars/panel/trajectory-json.mjs')
        archive.getinfo('extension/sidecars/panel/trajectory-reader.mjs')
        archive.getinfo('extension/sidecars/panel/transcript.mjs')
        archive.getinfo('extension/sidecars/panel/local-conversations.mjs')
        if require_native:
            for required in RELEASE_NATIVE_ADDONS:
                archive.getinfo('extension/' + required)
    return [bundle, checksum, ide, ide_checksum]


class GitHub:
    def __init__(self, repository, token):
        self.base = 'https://api.github.com/repos/' + repository + '/'
        self.headers = {'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.github+json',
                        'User-Agent': 'Antigravity-Dashboard-Release'}

    def request(self, method, path, data=None, content_type='application/json'):
        url = path if path.startswith('https://') else self.base + path
        if urllib.parse.urlparse(url).hostname not in {'api.github.com', 'uploads.github.com'}:
            raise ValueError('Untrusted release endpoint')
        body = json.dumps(data).encode() if isinstance(data, dict) else data
        req = urllib.request.Request(url, data=body, method=method,
                                     headers={**self.headers, 'Content-Type': content_type})
        with urllib.request.urlopen(req, timeout=60) as response:
            result = response.read()
            return json.loads(result) if result else None

    def find(self, tag):
        page = 1
        while True:
            releases = self.request('GET', f'releases?per_page=100&page={page}')
            found = next((release for release in releases if release['tag_name'] == tag), None)
            if found or len(releases) < 100:
                return found
            page += 1


def publish(client, tag, commit, notes, assets):
    release = client.find(tag)
    if release and not release['draft']:
        raise ValueError('Release is already public; withdraw it before replacing its package')
    details = {'tag_name': tag, 'target_commitish': commit, 'name': 'Antigravity Dashboard ' + tag,
               'body': notes, 'draft': True, 'prerelease': False}
    release = client.request('PATCH', 'releases/' + str(release['id']), details) if release else client.request('POST', 'releases', details)
    # All replacements happen while the release is private. Failed uploads leave
    # a draft, never a publicly visible mix of an old ZIP and a new checksum.
    for asset in assets:
        existing = next((entry for entry in release['assets'] if entry['name'] == asset.name), None)
        if existing:
            client.request('DELETE', 'releases/assets/' + str(existing['id']))
        upload = release['upload_url'].split('{', 1)[0] + '?name=' + urllib.parse.quote(asset.name)
        client.request('POST', upload, asset.read_bytes(), 'application/octet-stream')
    uploaded = client.request('GET', 'releases/' + str(release['id']))
    if {asset.name for asset in assets} != {entry['name'] for entry in uploaded['assets']}:
        raise ValueError('Uploaded assets differ from the checked package')
    result = client.request('PATCH', 'releases/' + str(release['id']), {'draft': False, 'make_latest': 'true'})
    if result['draft'] or result['tag_name'] != tag:
        raise ValueError('Publication verification failed')
    return result['html_url']


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    tag = os.environ['GITHUB_REF_NAME']
    assets = checked_assets(root, tag)
    client = GitHub(os.environ['GITHUB_REPOSITORY'], os.environ['GH_TOKEN'])
    print(publish(client, tag, os.environ['GITHUB_SHA'], (root / 'GITHUB_RELEASE.md').read_text(encoding='utf-8'), assets))
