#!/usr/bin/env python3
"""Generates one site per game (web/games.json) into web/dist/<site>/: page, manifest, icons, service
worker and a copy of the engine. Run by web/build.sh. Usage: make_pages.py <root> <build id> <port version>
Each site is published to the GitHub repo of the same name by web/deploy.sh."""
import datetime, html, json, os, shutil, sys

root, build_id = sys.argv[1], sys.argv[2]
port_version = sys.argv[3] if len(sys.argv) > 3 else 'dev'
web = os.path.join(root, 'web')
dist = os.path.join(web, 'dist')
template = open(os.path.join(web, 'index.html'), encoding='utf-8').read()
install_template = open(os.path.join(web, 'install.html'), encoding='utf-8').read()
config = json.load(open(os.path.join(web, 'games.json'), encoding='utf-8'))
build_date = datetime.datetime.strptime(build_id[:8], '%Y%m%d').strftime('%Y-%m-%d')
changelog = json.load(open(os.path.join(web, 'changelog.json'), encoding='utf-8'))['entries']
release = port_version.split('-')[0]
if port_version != 'dev' and release not in [e['version'] for e in changelog]:
    print(f'  WARNING: web/changelog.json has no entry for {release}')

CHANGELOG_SHOWN = 4  # newest entries shown open; older ones go under "Older versions"


def render_changelog(game_id):
    entries = [e for e in changelog if game_id in e.get('games', [game_id])]
    def item(e):
        date = datetime.datetime.strptime(e['date'], '%Y-%m-%d')
        notes = ''.join(f'<li>{n}</li>' for n in e['notes'])
        return (f'<li><div class="change-head"><strong>v{html.escape(e["version"])}</strong>'
                f'<time datetime="{e["date"]}">{date.day} {date:%b %Y}</time></div><ul>{notes}</ul></li>')
    out = '<ol class="changes">' + ''.join(item(e) for e in entries[:CHANGELOG_SHOWN]) + '</ol>'
    if len(entries) > CHANGELOG_SHOWN:
        out += ('<details class="older"><summary>Older versions</summary><ol class="changes">' +
                ''.join(item(e) for e in entries[CHANGELOG_SHOWN:]) + '</ol></details>')
    return out


def render_install(g):
    i = g['install']
    changes = render_changelog(g['id'])
    reqs = ''
    for name, detail, tone, label in i['requirements']:
        badge = f'<span class="badge {tone}">{html.escape(label)}</span>' if label else ''
        reqs += f'<li><div><strong>{html.escape(name)}</strong><span class="muted">{detail}</span></div>{badge}</li>'
    values = {
        'TITLE': g['title'], 'SHORT_TITLE': g['shortTitle'], 'VERSION_LABEL': i['versionLabel'],
        'BUILD_DATE': build_date, 'PORT_VERSION': port_version, 'INTRO': i['intro'], 'BETA_NOTE': i['betaNote'],
        'LIMITS': ''.join(f'<li>{x}</li>' for x in i['limits']), 'DOWNLOAD_NOTE': i['downloadNote'],
        'SAVES_NOTE': i['saves'], 'UPDATES_NOTE': i['updates'], 'REQUIREMENTS': reqs,
        'FILES_STEP': i['filesStep'], 'CREDITS': i['credits'], 'REPO_URL': i['repo'],
        'REPO_NAME': i['repoName'], 'HUB_URL': config['hubUrl'], 'CHANGELOG': changes,
    }
    page = install_template
    for k, v in values.items():
        page = page.replace('{{' + k + '}}', v)
    assert '{{' not in page, 'unfilled placeholder in install.html'
    return page

sw_template = open(os.path.join(web, 'sw.js'), encoding='utf-8').read()

for g in config['games']:
    site = os.path.join(dist, g['site'])
    out = os.path.join(site, g['dir'])
    os.makedirs(out, exist_ok=True)
    for f in ('s1fs2a.js', 's1fs2a.wasm', 'launcher.js'):  # each site carries its own engine copy
        shutil.copy(os.path.join(dist, f), site)
    engine = '../' * (len([p for p in g['dir'].split('/') if p]))  # path from the page to the engine files
    game = dict(g['game'], id=g['id'], enginePath=engine, version=port_version)

    page = (template.replace('__TITLE__', g['title']).replace('__SHORT_TITLE__', g['shortTitle'])
            .replace('__SETUP_TEXT__', g['setupText']).replace('__ENGINE_PATH__', engine)
            .replace('__GAME_JSON__', json.dumps(game)))
    open(os.path.join(out, 'index.html'), 'w', encoding='utf-8').write(page)
    # Instructions page next to the game, sharing its manifest: installing from it opens the game
    open(os.path.join(out, 'install.html'), 'w', encoding='utf-8').write(render_install(g))
    shutil.copy(os.path.join(web, 'site.css'), out)

    for n in (180, 192, 512):
        shutil.copy(os.path.join(root, g['icons'], f'icon-{n}.png'), out)

    json.dump({
        'name': g['title'], 'short_name': g['shortTitle'], 'start_url': './index.html', 'scope': './',
        'display': 'fullscreen', 'orientation': 'landscape', 'background_color': '#000000', 'theme_color': '#000000',
        'icons': [{'src': f'icon-{n}.png', 'sizes': f'{n}x{n}', 'type': 'image/png'} for n in (192, 512)],
    }, open(os.path.join(out, 'manifest.json'), 'w', encoding='utf-8'), indent=2)

    files = ['./', 'index.html', 'install.html', 'site.css', 'manifest.json', 'icon-180.png', 'icon-192.png', 'icon-512.png',
             engine + 'launcher.js', engine + 's1fs2a.js', engine + 's1fs2a.wasm']
    sw = (sw_template.replace('__CACHE_PREFIX__', g['id']).replace('__BUILD_ID__', build_id)
          .replace('__FILES__', json.dumps(files)))
    open(os.path.join(out, 'sw.js'), 'w', encoding='utf-8').write(sw)
    print(f"  site: {g['title']} -> dist/{g['site']}/{g['dir']}")

for f in ('s1fs2a.js', 's1fs2a.wasm', 'launcher.js'):
    os.remove(os.path.join(dist, f))
