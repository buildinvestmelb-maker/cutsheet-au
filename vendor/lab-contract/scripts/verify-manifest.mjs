#!/usr/bin/env node
/* ================= Development Awareness · Contract SHA-256 Manifest =================
 * Zero-dependency SHA-256 manifest generator and integrity verifier for vendored
 * copies of @development-awareness/lab-contract in Lab application repositories.
 *
 * Usage:
 *   node scripts/verify-manifest.mjs --write   # regenerate manifest.sha256.json
 *   node scripts/verify-manifest.mjs --check   # verify every vendored file matches
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(PKG_ROOT, 'manifest.sha256.json');

const TRACKED_ROOT_FILES = ['README.md', 'package.json'];
const TRACKED_DIRS = ['golden', 'scripts', 'src', 'types'];

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function collectFiles(rootDir) {
  const relPaths = [];

  for (const name of TRACKED_ROOT_FILES) {
    const abs = path.join(rootDir, name);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      relPaths.push(name);
    }
  }

  for (const dirName of TRACKED_DIRS) {
    const start = path.join(rootDir, dirName);
    if (!fs.existsSync(start)) continue;
    const walk = (current) => {
      const entries = fs.readdirSync(current, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const abs = path.join(current, entry.name);
        if (entry.isDirectory()) {
          walk(abs);
        } else if (entry.isFile()) {
          relPaths.push(toPosix(path.relative(rootDir, abs)));
        }
      }
    };
    walk(start);
  }

  relPaths.sort((a, b) => a.localeCompare(b));
  return relPaths;
}

function hashFileNormalised(absPath) {
  // Normalise CRLF to LF so Windows and Linux checkouts compute identical digests.
  const raw = fs.readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export function buildManifest(rootDir = PKG_ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const relPaths = collectFiles(rootDir);
  const files = {};
  const bundleHash = crypto.createHash('sha256');

  for (const rel of relPaths) {
    const digest = hashFileNormalised(path.join(rootDir, rel));
    files[rel] = digest;
    bundleHash.update(`${rel}:${digest}\n`, 'utf8');
  }

  return {
    packageName: pkg.name,
    packageVersion: pkg.version,
    schemaVersion: 2,
    protocolMajor: 2,
    algorithm: 'sha256',
    bundleSha256: bundleHash.digest('hex'),
    files,
  };
}

export function verifyManifest(rootDir = PKG_ROOT, manifestPath = path.join(rootDir, 'manifest.sha256.json')) {
  if (!fs.existsSync(manifestPath)) {
    return {
      ok: false,
      errors: [`Manifest file not found at ${manifestPath}.`],
    };
  }

  let expected;
  try {
    expected = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      errors: [`Manifest JSON could not be parsed: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  const actual = buildManifest(rootDir);
  const errors = [];

  if (expected.packageName !== actual.packageName) {
    errors.push(`Package name mismatch: expected "${expected.packageName}", found "${actual.packageName}".`);
  }
  if (expected.packageVersion !== actual.packageVersion) {
    errors.push(`Package version mismatch: expected "${expected.packageVersion}", found "${actual.packageVersion}".`);
  }

  const expectedFiles = expected.files && typeof expected.files === 'object' ? expected.files : {};
  const expectedKeys = Object.keys(expectedFiles).sort();
  const actualKeys = Object.keys(actual.files).sort();

  for (const key of expectedKeys) {
    if (!Object.prototype.hasOwnProperty.call(actual.files, key)) {
      errors.push(`Missing vendored file: ${key}`);
    } else if (actual.files[key] !== expectedFiles[key]) {
      errors.push(`Modified vendored file: ${key} (expected ${expectedFiles[key]}, found ${actual.files[key]})`);
    }
  }

  for (const key of actualKeys) {
    if (!Object.prototype.hasOwnProperty.call(expectedFiles, key)) {
      errors.push(`Unexpected untracked file in vendored contract: ${key}`);
    }
  }

  if (expected.bundleSha256 !== actual.bundleSha256) {
    errors.push(`Bundle SHA-256 mismatch: expected ${expected.bundleSha256}, found ${actual.bundleSha256}`);
  }

  return errors.length ? { ok: false, errors, actual } : { ok: true, actual };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv.includes('--write') ? 'write' : 'check';
  if (mode === 'write') {
    const manifest = buildManifest(PKG_ROOT);
    fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`Wrote ${path.relative(PKG_ROOT, MANIFEST_PATH)} (${Object.keys(manifest.files).length} files, bundle ${manifest.bundleSha256.slice(0, 12)}).`);
  } else {
    const result = verifyManifest(PKG_ROOT, MANIFEST_PATH);
    if (!result.ok) {
      console.error('Contract manifest check failed:');
      for (const line of result.errors) {
        console.error(`  - ${line}`);
      }
      process.exit(1);
    }
    console.log(`Contract manifest verified (${Object.keys(result.actual.files).length} files, bundle ${result.actual.bundleSha256.slice(0, 12)}).`);
  }
}
