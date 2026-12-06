#!/usr/bin/env node
/**
 * Builds the plugin and produces GitHub Release-ready tarballs:
 *   - dsh-sillytavern-<version>.tgz  (versioned archive)
 *   - dsh-sillytavern.tgz            (stable filename for /releases/latest/download/dsh-sillytavern.tgz)
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const versionedName = `${pkg.name}-${pkg.version}.tgz`;
const stableName = `${pkg.name}.tgz`;

console.log(`[pack-release] Packing ${pkg.name}@${pkg.version} ...`);
execSync('npm pack', { cwd: repoRoot, stdio: 'inherit' });

const versionedPath = path.join(repoRoot, versionedName);
const stablePath = path.join(repoRoot, stableName);

if (!fs.existsSync(versionedPath)) {
  throw new Error(`Expected tarball not found: ${versionedPath}`);
}

fs.copyFileSync(versionedPath, stablePath);
const sizeKb = (fs.statSync(stablePath).size / 1024).toFixed(1);
console.log(`\n[pack-release] Done (${sizeKb} KB):`);
console.log(`  - ${versionedName}`);
console.log(`  - ${stableName}`);
console.log('\nUpload both files to your GitHub Release so users can install via:');
console.log(
  `  dsh plugin --profile desktop add "https://github.com/Sanrifo/dsh-strp/releases/latest/download/${stableName}"`,
);
