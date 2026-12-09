#!/usr/bin/env python3
"""Build dist/text_animation.inu.js directly from open Java and JS sources.

Compiles src/java/**/*.java targeting Java 8, converts classes to Dalvik
bytecode with d8 (or r8.jar), and injects the Base64-encoded DEX into src/plugin.js.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JAVA_SRC = ROOT / 'src' / 'java'
PLUGIN_TEMPLATE = ROOT / 'src' / 'plugin.js'
DEFAULT_OUT = ROOT / 'dist' / 'text_animation.inu.js'
PLACEHOLDER = '__DEX_BASE64__'


def version_key(path: Path):
    parts = [int(p) for p in re.findall(r'\d+', path.name)]
    return parts or [0]


def sdk_roots():
    candidates = []
    for env in ('ANDROID_HOME', 'ANDROID_SDK_ROOT'):
        val = os.environ.get(env)
        if val:
            candidates.append(Path(val))
    candidates.extend([
        Path.home() / 'Android' / 'Sdk',
        Path('/usr/lib/android-sdk'),
        Path('/opt/android-sdk'),
    ])
    seen = set()
    out = []
    for p in candidates:
        resolved = p.expanduser()
        if resolved not in seen and resolved.is_dir():
            seen.add(resolved)
            out.append(resolved)
    return out


def find_android_jar(explicit):
    if explicit:
        p = Path(explicit).expanduser().resolve()
        if not p.is_file():
            raise FileNotFoundError(f'android.jar not found: {p}')
        return p
    for root in sdk_roots():
        platforms = sorted(
            (root / 'platforms').glob('android-*/android.jar'),
            key=lambda p: version_key(p.parent),
            reverse=True,
        )
        if platforms:
            return platforms[0]
    raise FileNotFoundError(
        'Could not locate android.jar. Set ANDROID_HOME/ANDROID_SDK_ROOT or pass --android-jar.'
    )


def find_dexer(explicit_d8, explicit_r8):
    if explicit_r8:
        p = Path(explicit_r8).expanduser().resolve()
        if not p.is_file():
            raise FileNotFoundError(f'r8.jar not found: {p}')
        return ('r8', p)
    if explicit_d8:
        p = Path(explicit_d8).expanduser().resolve()
        if not p.is_file():
            raise FileNotFoundError(f'd8 not found: {p}')
        return ('d8', p)
    on_path = shutil.which('d8')
    if on_path:
        return ('d8', Path(on_path))
    for root in sdk_roots():
        for bt in sorted((root / 'build-tools').glob('*'), key=version_key, reverse=True):
            for name in ('d8', 'd8.bat'):
                cand = bt / name
                if cand.is_file():
                    return ('d8', cand)
            r8_jar = bt / 'lib' / 'd8.jar'
            if r8_jar.is_file():
                return ('r8', r8_jar)
    raise FileNotFoundError(
        'Could not locate d8 or r8.jar. Set ANDROID_HOME/ANDROID_SDK_ROOT or pass --d8 / --r8-jar.'
    )


def run(cmd):
    subprocess.run([str(x) for x in cmd], check=True)


def javac_target_flags(javac_bin: str) -> list[str]:
    proc = subprocess.run([javac_bin, '-version'], capture_output=True, text=True, check=False)
    ver_out = (proc.stdout or '') + (proc.stderr or '')
    if re.search(r'\b1\.8\.', ver_out):
        return ['-source', '8', '-target', '8']
    return ['--release', '8']


def build(android_jar: Path, dexer, json_jar: Path | None, out_path: Path, keep_dex: Path | None):
    javac = shutil.which('javac')
    if not javac:
        raise FileNotFoundError('javac not found on PATH (JDK 8+ required)')

    java_files = sorted(JAVA_SRC.rglob('*.java'))
    if not java_files:
        raise FileNotFoundError(f'No .java sources found under {JAVA_SRC}')

    template = PLUGIN_TEMPLATE.read_text(encoding='utf-8')
    if template.count(PLACEHOLDER) != 1:
        raise ValueError(f'Expected exactly one {PLACEHOLDER!r} placeholder in {PLUGIN_TEMPLATE}')

    classpath_entries = [str(android_jar)]
    if json_jar is not None:
        classpath_entries.append(str(json_jar))
    classpath = os.pathsep.join(classpath_entries)

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        classes_dir = tmp_dir / 'classes'
        dex_dir = tmp_dir / 'dex'
        classes_dir.mkdir()
        dex_dir.mkdir()

        run([
            javac,
            *javac_target_flags(javac),
            '-encoding', 'UTF-8',
            '-cp', classpath,
            '-d', classes_dir,
            *java_files,
        ])

        class_files = sorted(classes_dir.rglob('*.class'))
        if not class_files:
            raise RuntimeError('javac produced no .class files')

        dexer_kind, dexer_path = dexer
        d8_args = [
            '--min-api', '26',
            '--lib', str(android_jar),
            '--output', str(dex_dir),
            *[str(c) for c in class_files],
        ]
        if dexer_kind == 'd8':
            run([str(dexer_path), *d8_args])
        else:
            java_bin = shutil.which('java')
            if not java_bin:
                raise FileNotFoundError('java not found on PATH (required to run r8.jar)')
            run([java_bin, '-cp', str(dexer_path), 'com.android.tools.r8.D8', *d8_args])

        dex_file = dex_dir / 'classes.dex'
        if not dex_file.is_file():
            raise RuntimeError(f'Dexer did not produce {dex_file}')

        dex_bytes = dex_file.read_bytes()
        if keep_dex is not None:
            keep_dex.parent.mkdir(parents=True, exist_ok=True)
            keep_dex.write_bytes(dex_bytes)

    dex_b64 = base64.b64encode(dex_bytes).decode('ascii')
    built_plugin = template.replace(PLACEHOLDER, dex_b64, 1)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(built_plugin, encoding='utf-8')

    dex_sha = hashlib.sha256(dex_bytes).hexdigest()
    out_sha = hashlib.sha256(built_plugin.encode('utf-8')).hexdigest()
    print(f'Compiled {len(java_files)} Java files -> classes.dex ({len(dex_bytes)} bytes, sha256={dex_sha})')
    print(f'Wrote {out_path} ({len(built_plugin)} chars, sha256={out_sha})')


def main():
    parser = argparse.ArgumentParser(description='Build Text Animation Inugram plugin from source.')
    parser.add_argument('--android-jar', help='Path to Android SDK android.jar')
    parser.add_argument('--d8', help='Path to Android SDK d8 executable')
    parser.add_argument('--r8-jar', help='Path to r8.jar / d8.jar (invoked via java -cp ... com.android.tools.r8.D8)')
    parser.add_argument('--json-jar', help='Optional standalone org.json jar if android.jar omits it')
    parser.add_argument('--out', default=str(DEFAULT_OUT), help=f'Output .inu.js path (default: {DEFAULT_OUT})')
    parser.add_argument('--keep-dex', help='Optional path to save the compiled classes.dex for inspection')
    args = parser.parse_args()

    android_jar = find_android_jar(args.android_jar)
    dexer = find_dexer(args.d8, args.r8_jar)
    json_jar = Path(args.json_jar).expanduser().resolve() if args.json_jar else None
    if json_jar is not None and not json_jar.is_file():
        raise FileNotFoundError(f'json.jar not found: {json_jar}')

    build(
        android_jar=android_jar,
        dexer=dexer,
        json_jar=json_jar,
        out_path=Path(args.out).expanduser().resolve(),
        keep_dex=Path(args.keep_dex).expanduser().resolve() if args.keep_dex else None,
    )


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(f'Build failed: {exc}', file=sys.stderr)
        sys.exit(1)
