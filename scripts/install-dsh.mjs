#!/usr/bin/env node
/**
 * Cross-platform (Windows / macOS / Linux) source installer for DSH & DSH NEXT.
 * Links the local repository into ~/.dsh/profiles/<profile>/node_modules/dsh-sillytavern
 * and registers it in package.json (`dependencies` + `dsh.profile.bundles`).
 *
 * Usage:
 *   node scripts/install-dsh.mjs [--profile desktop|web] [--dsh-home <path>] [--skip-build]
 *   node scripts/install-dsh.mjs --uninstall [--profile desktop|web]
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
function getFlagValue(name, fallback) {
  const eq = args.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--')) return args[idx + 1];
  return fallback;
}

const profileName = getFlagValue('--profile', 'desktop');
const dshHome = getFlagValue('--dsh-home', process.env.DSH_HOME || path.join(os.homedir(), '.dsh'));
const uninstall = args.includes('--uninstall');
const skipBuild = args.includes('--skip-build');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgName = 'dsh-sillytavern';
const profileDir = path.join(dshHome, 'profiles', profileName);
const profilePkgPath = path.join(profileDir, 'package.json');
const targetLink = path.join(profileDir, 'node_modules', pkgName);

if (!fs.existsSync(profilePkgPath)) {
  console.error(`DSH profile not found: ${profilePkgPath}`);
  console.error('Please launch DSH / DSH NEXT at least once to initialize the profile, or specify --profile / --dsh-home.');
  process.exit(1);
}

const profilePkg = JSON.parse(fs.readFileSync(profilePkgPath, 'utf8'));

if (uninstall) {
  console.log(`[uninstall] Removing ${pkgName} from profile "${profileName}"...`);
  if (fs.existsSync(targetLink)) {
    fs.rmSync(targetLink, { recursive: true, force: true });
  }
  if (profilePkg.dependencies && pkgName in profilePkg.dependencies) {
    delete profilePkg.dependencies[pkgName];
  }
  if (Array.isArray(profilePkg.dsh?.profile?.bundles)) {
    profilePkg.dsh.profile.bundles = profilePkg.dsh.profile.bundles.filter((b) => b !== pkgName);
  }
  fs.writeFileSync(profilePkgPath, JSON.stringify(profilePkg, null, 2) + '\n', 'utf8');
  console.log('[uninstall] Done. Restart DSH / DSH NEXT to apply changes.');
  process.exit(0);
}

if (!skipBuild) {
  console.log('[1/3] Building dsh-sillytavern...');
  execSync('npm run build', { cwd: repoRoot, stdio: 'inherit' });
} else {
  console.log('[1/3] Skipping build (--skip-build).');
}

console.log(`[2/3] Linking ${repoRoot} -> ${targetLink} ...`);
fs.mkdirSync(path.dirname(targetLink), { recursive: true });
if (fs.existsSync(targetLink) || fs.lstatSync(targetLink, { throwIfNoEntry: false })) {
  fs.rmSync(targetLink, { recursive: true, force: true });
}
fs.symlinkSync(repoRoot, targetLink, process.platform === 'win32' ? 'junction' : 'dir');

console.log(`[3/3] Updating ${profilePkgPath} ...`);
const fileSpec = `file:${repoRoot.replace(/\\/g, '/')}`;
profilePkg.dependencies = profilePkg.dependencies || {};
profilePkg.dependencies[pkgName] = fileSpec;

profilePkg.dsh = profilePkg.dsh || {};
profilePkg.dsh.profile = profilePkg.dsh.profile || {};
profilePkg.dsh.profile.bundles = Array.isArray(profilePkg.dsh.profile.bundles)
  ? profilePkg.dsh.profile.bundles
  : [];
if (!profilePkg.dsh.profile.bundles.includes(pkgName)) {
  profilePkg.dsh.profile.bundles.push(pkgName);
}

fs.writeFileSync(profilePkgPath, JSON.stringify(profilePkg, null, 2) + '\n', 'utf8');
console.log(`\nDone! Restart DSH / DSH NEXT (profile: ${profileName}) and open "STRP" from the left sidebar.`);
