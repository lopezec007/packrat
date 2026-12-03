#!/usr/bin/env python3
"""Make internal/icons/mdi.txt.gz from a copy of the @mdi/svg package.

    npm pack @mdi/svg@7.4.47 && tar xzf mdi-svg-7.4.47.tgz
    python3 -I scripts/mdi-import.py package internal/icons/mdi.txt.gz

One line per icon that is not deprecated: its name, the path of its 24x24
drawing, and the words it is also found by (its aliases and tags), separated
by tabs. The package's LICENSE goes beside it (internal/icons/LICENSE).
"""
import gzip, json, os, re, sys

src, out = sys.argv[1], sys.argv[2]
meta = json.load(open(os.path.join(src, 'meta.json'), encoding='utf-8'))
version = json.load(open(os.path.join(src, 'package.json'), encoding='utf-8'))['version']
lines = []
for icon in sorted(meta, key=lambda m: m['name']):
    if icon['deprecated']:
        continue
    name = icon['name']
    if not re.fullmatch(r'[a-z0-9]+(-[a-z0-9]+)*', name):
        sys.exit(f'unexpected icon name {name!r}')
    svg = open(os.path.join(src, 'svg', name + '.svg'), encoding='utf-8').read()
    paths = re.findall(r'<path d="([^"]*)"', svg)
    if len(paths) != 1 or not re.search(r'viewBox="0 0 24 24"', svg):
        sys.exit(f'{name}: expected one path on a 24x24 view box')
    words = ' '.join(sorted({w.lower() for w in icon['aliases'] + icon['tags']}))
    lines.append(f'{name}\t{paths[0]}\t{words}'.replace('\n', ' '))
with gzip.GzipFile(out, 'wb', mtime=0) as f:
    f.write(f'# Material Design Icons {version} (Pictogrammers), {len(lines)} icons\n'.encode())
    f.write(('\n'.join(lines) + '\n').encode())
print(f'{len(lines)} icons from @mdi/svg {version} -> {out}')
