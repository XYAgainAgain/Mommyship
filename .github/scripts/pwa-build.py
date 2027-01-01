"""Post-build PWA step: writes the service worker's file lists and stamps the build id.

Usage: python .github/scripts/pwa-build.py SITE_DIR [--build ID]

- SITE_DIR/precache.json      site shell the worker caches on install (rules, CSS/JS, fonts, art;
                               never downloads/ or the assets/rules/ ZIP staging)
- SITE_DIR/galaxy/offline.json every galaxy + vendored Three.js file with size and hash, for the
                               "Offline Galaxy Map" button and stale-entry eviction
- SITE_DIR/galaxy.html         the files each view fetches ahead, from the import graph
- SITE_DIR/sw.js               __BUILD__ replaced with ID (or a timestamp)
- SITE_DIR/manifests/          one <variant>.webmanifest per assets/icons/<variant>/ folder holding an
                               icon-512.png (the Logo Lab's export layout), plus index.json listing them
"""
import argparse
import copy
import hashlib
import json
import posixpath
import re
import sys
import time
from pathlib import Path

SHELL_EXCLUDE_DIRS = {'osminok', 'galaxy', 'vendor', 'search', 'downloads'}
# 8 MB of ZIP staging, and 2 MB of songs that each cache on first play
SHELL_EXCLUDE_SUBDIRS = {('assets', 'rules'), ('cuckblox', 'music')}
# sine-sculptor-player.js is the Tone player, which CUCKBLOX never loads
SHELL_EXCLUDE_FILES = {'404.html', 'sitemap.xml', 'sitemap.xml.gz', 'objects.inv', 'sw.js', 'precache.json', 'sine-sculptor-player.js',
                       # Fetched only when picked
                       'OpenDyslexic-Regular.woff2'}
SHELL_ASSET_SUFFIXES = {'.css', '.js', '.woff2', '.svg', '.png', '.webmanifest', '.json'}
# Pages reference only the WebP copies
SHELL_IMAGE_SUFFIXES = {'.webp'}
AUDIO_SUFFIXES = {'.ogg', '.mp3', '.wav', '.m4a', '.opus'}
# Must match the [\w-] check in pwa.js and main.html
VARIANT_ID = re.compile(r'^[A-Za-z0-9_-]+$')
SAFE_FILE = re.compile(r'^[A-Za-z0-9._-]+$')
HEX_COLOR = re.compile(r'^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$')


def url_for(site: Path, p: Path) -> str:
    rel = p.relative_to(site).as_posix()
    if rel.endswith('index.html'):
        rel = rel[:-len('index.html')]
    return '/' + rel


def shell_files(site: Path):
    out = []
    for p in sorted(site.rglob('*')):
        if not p.is_file():
            continue
        rel = p.relative_to(site)
        top = rel.parts[0] if len(rel.parts) > 1 else ''
        # Redirects to the map, which the shell holds
        if rel.as_posix() == 'galaxy/index.html':
            out.append(url_for(site, p))
            continue
        if top in SHELL_EXCLUDE_DIRS or rel.name in SHELL_EXCLUDE_FILES:
            continue
        # Zensical ships its classic stylesheets too, but only the modern ones load
        if 'classic' in rel.parts:
            continue
        if rel.parts[:2] in SHELL_EXCLUDE_SUBDIRS:
            continue
        # Only the list thumbnail; installing fetches the rest online
        if rel.parts[:2] == ('assets', 'icons') and len(rel.parts) > 3:
            if rel.name != 'icon-192.png' or len(rel.parts) != 4 or not (p.parent / 'icon-512.png').is_file():
                continue
        if rel.name == 'index.html' or rel.suffix == '.html':
            out.append(url_for(site, p))
        # Read by the Copy as Markdown button
        elif rel.name == 'index.md':
            out.append(url_for(site, p))
        elif rel.parts[0] == 'assets' and 'images' in rel.parts:
            if p.suffix in SHELL_IMAGE_SUFFIXES or p.suffix == '.svg':
                out.append(url_for(site, p))
        elif rel.parts[0] == 'assets' and 'audio' in rel.parts:
            continue
        elif p.suffix in SHELL_ASSET_SUFFIXES:
            out.append(url_for(site, p))
    for idx in (site / 'search.json', site / 'search' / 'search_index.json'):
        if idx.is_file():
            out.append(url_for(site, idx))
    return list(dict.fromkeys(out))


# Line starts only, which skips the examples in Three.js's comments
STATIC_IMPORT = re.compile(r'''^(?:import|export)\b(?:[^'";]*?\bfrom)?\s*['"]([^'"]+)['"]''', re.M)
DYNAMIC_IMPORT = re.compile(r'''\bimport\(\s*['"]([^'"]+)['"]''')
WORKER = re.compile(r'''new Worker\(new URL\(['"]([^'"]+)['"], import\.meta\.url''')
IMPORT_MAP = re.compile(r'<script type="importmap">(.*?)</script>', re.S)
AHEAD_SLOT = '{ map: [], galaxy: [] }'
# Loaded only by a sassy link or a jump, so never fetched ahead or on a worker update
ON_DEMAND = ['galaxy/arrive-warp.js', 'galaxy/arrive-streaks.js', 'galaxy/let-me-spoogle.js', 'galaxy/let-me-spoogle-glove.js', 'galaxy/let-me-spoogle.css']


def import_graph(site: Path, entry: str, imports: dict, skip=(), workers=False):
    """Every module that `entry` can import, itself included, as site-relative paths. Workers are extra."""
    found = []
    queue = [entry]
    while queue:
        rel = queue.pop(0)
        if rel in found or rel in skip:
            continue
        file = site / rel
        if not file.is_file():
            sys.exit(f'pwa-build: {rel} is imported but missing')
        found.append(rel)
        text = file.read_text(encoding='utf-8')
        names = STATIC_IMPORT.findall(text)
        if not rel.startswith('vendor/'):
            names += DYNAMIC_IMPORT.findall(text)
            if workers:
                names += WORKER.findall(text)
        for name in names:
            if name.startswith('.'):
                target = posixpath.normpath(posixpath.join(posixpath.dirname(rel), name))
            else:
                prefix = max((k for k in imports if name == k or (k.endswith('/') and name.startswith(k))), key=len, default=None)
                if prefix is None:
                    sys.exit(f'pwa-build: {rel} imports {name}, which the import map lacks')
                target = posixpath.normpath(imports[prefix] + name[len(prefix):])
            queue.append(target)
    return found


def fill_ahead_lists(site: Path):
    """Writes the preload lists into galaxy.html, and returns the 2D map's scripts as URLs."""
    page = site / 'galaxy.html'
    if not page.is_file():
        return set()
    text = page.read_bytes().decode('utf-8')
    if text.count(AHEAD_SLOT) != 1:
        sys.exit('pwa-build: galaxy.html has no empty gxFiles lists')
    imports = json.loads(IMPORT_MAP.search(text).group(1))['imports']
    view3d = 'galaxy/galaxy.js'
    skip = {view3d, *ON_DEMAND}
    for name in ON_DEMAND:
        if not (site / name).is_file():
            sys.exit(f'pwa-build: ON_DEMAND lists {name}, which is missing')
    light = import_graph(site, 'galaxy/main.js', imports, skip=skip)
    reach = import_graph(site, 'galaxy/main.js', imports, skip=skip, workers=True)
    heavy = [f for f in reach if f.startswith('vendor/') or '/tsl/' in f]
    if heavy:
        sys.exit('pwa-build: the 2D map must load without Three.js, but it imports ' + ', '.join(heavy))
    full = [f for f in import_graph(site, view3d, imports, skip=ON_DEMAND) if f not in light]
    page.write_bytes(text.replace(AHEAD_SLOT, json.dumps({'map': light, 'galaxy': full})).encode('utf-8'))
    return {'/' + f for f in reach}


def galaxy_files(site: Path):
    # Hashes must match contentHash in sw.js and pwa.js
    out = []
    light = fill_ahead_lists(site)
    roots = [site / 'galaxy', site / 'vendor']
    for root in roots:
        if not root.is_dir():
            continue
        for p in sorted(root.rglob('*')):
            if not p.is_file() or p.suffix in AUDIO_SUFFIXES or p.name == 'offline.json':
                continue
            data = p.read_bytes()
            url = url_for(site, p)
            entry = {'url': url, 'size': len(data), 'hash': hashlib.sha256(data).hexdigest()[:12]}
            # sw.js skips the 3D scripts for visitors who only open the 2D map
            if url in light:
                entry['map'] = True
            if url[1:] in ON_DEMAND:
                entry['onDemand'] = True
            out.append(entry)
    page = site / 'galaxy.html'
    if page.is_file():
        data = page.read_bytes()
        out.append({'url': '/galaxy.html', 'size': len(data), 'hash': hashlib.sha256(data).hexdigest()[:12]})
    return out


def variant_icons(icons, folder: Path, vid: str, keep_missing: bool):
    """Point each icon at the variant's file of the same name. Shortcuts keep the root icon when the
    variant lacks that file, so they never end up iconless; the app's own list just drops it."""
    out = []
    for icon in icons:
        if not isinstance(icon, dict):
            continue
        name = str(icon.get('src', '')).rsplit('/', 1)[-1]
        # A variant's icon.svg is foreground only
        if name and not name.endswith('.svg') and (folder / name).is_file():
            out.append({**icon, 'src': f'/assets/icons/{vid}/{name}'})
        elif keep_missing:
            out.append(icon)
    return out


def variant_manifests(site: Path):
    """Clone the root manifest per icon variant: same id, start_url, scope, and shortcuts, so browsers
    treat every variant as the same app; only icons (and declared colors) change."""
    root = site / 'manifest.webmanifest'
    icons_dir = site / 'assets' / 'icons'
    out_dir = site / 'manifests'
    walls_dir = site / 'assets' / 'rules' / 'wallpapers'
    walls = sorted(p.name for p in walls_dir.iterdir() if p.is_file()) if walls_dir.is_dir() else []
    variants = []
    errors = []
    if out_dir.is_dir():
        for old in out_dir.glob('*.webmanifest'):
            old.unlink()
    if root.is_file() and icons_dir.is_dir():
        base = json.loads(root.read_text(encoding='utf-8'))
        for folder in sorted(p for p in icons_dir.iterdir() if p.is_dir()):
            vid = folder.name
            if not (folder / 'icon-512.png').is_file():
                errors.append(f'icon variant {vid!r} has no icon-512.png')
                continue
            if not VARIANT_ID.match(vid):
                errors.append(f'icon variant {vid!r}: folder names may only use letters, digits, - and _')
                continue
            meta = {}
            meta_file = folder / 'variant.json'
            if meta_file.is_file():
                try:
                    meta = json.loads(meta_file.read_text(encoding='utf-8'))
                except (ValueError, OSError) as e:
                    print(f'pwa-build: {meta_file} unreadable ({e}); using root colors', file=sys.stderr)
                if not isinstance(meta, dict):
                    meta = {}
            manifest = copy.deepcopy(base)
            manifest['icons'] = variant_icons(base.get('icons', []), folder, vid, keep_missing=False)
            for shortcut in manifest.get('shortcuts', []):
                if isinstance(shortcut, dict) and isinstance(shortcut.get('icons'), list):
                    shortcut['icons'] = variant_icons(shortcut['icons'], folder, vid, keep_missing=True)
            for key in ('theme_color', 'background_color'):
                value = meta.get(key)
                if isinstance(value, str) and HEX_COLOR.match(value):
                    manifest[key] = value
            out_dir.mkdir(exist_ok=True)
            (out_dir / f'{vid}.webmanifest').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
            thumb = 'icon-192.png' if (folder / 'icon-192.png').is_file() else 'icon-512.png'
            name = meta.get('name') if isinstance(meta.get('name'), str) and meta.get('name').strip() else vid
            entry = {
                'id': vid,
                'name': name.strip()[:80],
                'manifest': f'/manifests/{vid}.webmanifest',
                'thumb': f'/assets/icons/{vid}/{thumb}',
            }
            # Named <Variant-Id>-WxH.png; SAFE_FILE matches WALLPAPER_RE in pwa.js
            wall = next((w for w in walls if w.lower().startswith(vid.lower() + '-') and SAFE_FILE.match(w)), None)
            if wall:
                entry['wallpaper'] = f'/assets/rules/wallpapers/{wall}'
            variants.append(entry)
    if errors:
        sys.exit('pwa-build: ' + '; '.join(errors))
    out_dir.mkdir(exist_ok=True)
    (out_dir / 'index.json').write_text(json.dumps({'variants': variants}, indent=2) + '\n', encoding='utf-8')
    return variants


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('site')
    ap.add_argument('--build', default=time.strftime('%Y%m%d%H%M%S'))
    args = ap.parse_args()
    site = Path(args.site)
    if not (site / 'index.html').is_file():
        sys.exit(f'{site} does not look like a built site')

    # First, so the precache lists the variant manifests
    variants = variant_manifests(site)
    shell = shell_files(site)
    (site / 'precache.json').write_text(json.dumps({'build': args.build, 'files': shell}), encoding='utf-8')

    galaxy = galaxy_files(site)
    (site / 'galaxy' / 'offline.json').write_text(
        json.dumps({'build': args.build, 'files': galaxy}), encoding='utf-8')

    sw = site / 'sw.js'
    sw.write_text(sw.read_text(encoding='utf-8').replace('__BUILD__', args.build), encoding='utf-8')

    print(f'pwa-build {args.build}: {len(shell)} shell files, '
          f'{len(galaxy)} galaxy files ({sum(f["size"] for f in galaxy) / 1e6:.1f} MB), '
          f'{len(variants)} icon variant manifest(s)')


if __name__ == '__main__':
    main()
