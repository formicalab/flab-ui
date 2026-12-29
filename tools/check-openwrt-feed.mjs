#!/usr/bin/env node
// Validates an OpenWrt packages feed directory (`admin/flab-ui`) and optional PR commits against
// openwrt/packages' CONTRIBUTING.md, AI_POLICY.md, .github/formalities.json, .github/llm-review-rules.md,
// and openwrt/actions-shared-workflows' check_formalities.sh + test_entrypoint.sh contracts.
//
// Usage:
//   node tools/check-openwrt-feed.mjs (--packages <packages-repo> | --preview) [--source <flab-ui-repo>] [--subset] [--stage] [--version <x.y.z>] [--hash <sha256>] [--commits <base..head>] [--strict-test-sync] [--prepare-formalities <tmp-repo>]
//   node tools/check-openwrt-feed.mjs --extract-notes <notes-file> --version <x.y.z>
//   node tools/check-openwrt-feed.mjs --source <flab-ui-repo> --write-artifact-checksums <out-file>

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderMakefile } from './feed-makefile.mjs';

const MAX_SUBJECT_SOFT = 60;
const MAX_SUBJECT_HARD = 80;
const MAX_BODY_LINE = 100;
const TOOL_TRAILER_RE = /^(Co-authored-by|Assisted-by|Generated-by):.*\b(copilot|claude|gpt|openai|anthropic|cursor|gemini|codex|windsurf|aider|llm|bot)\b/im;
const SESSION_URL_RE = /https?:\/\/[^\s)]*(claude\.ai\/chat|chatgpt\.com\/share|copilot|session)/i;

// Lists every file under `dir`, recursively; none when it does not exist.
function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walkFiles(full) : [full];
  });
}

// The value of a "NAME:=value" Makefile variable, or null unless it is set exactly once.
function makeVar(text, name) {
  const matches = [...text.matchAll(new RegExp(`^${name}:=(.*)$`, 'gm'))];
  return matches.length === 1 ? matches[0][1].trim() : null;
}

// Validates `admin/flab-ui` (Makefile, test.sh, files/, patches/) and optional alignment with `sourceRoot`.
// When `allowSubset` is true (for phased upstream PRs), `Makefile` may package `flab-ui-base` plus a subset of
// `flab-ui-mod-*` modules (and optional `flab-ui` metapackage), provided `files/`, `test.sh`, pages and ACLs match that subset.
// Returns { errors: string[], warnings: string[] }.
export function checkFeed({ packageDir, sourceRoot = null, strictTestSync = false, allowSubset = false }) {
  const errors = [];
  const warnings = [];
  const makefilePath = path.join(packageDir, 'Makefile');
  if (!fs.existsSync(makefilePath)) {
    return { errors: [`Missing Makefile: ${makefilePath}`], warnings };
  }

  // 1. CRLF check (`formalities.json` check_crlf: true) across every file in the package directory.
  for (const file of walkFiles(packageDir)) {
    const rel = path.relative(packageDir, file).replaceAll('\\', '/');
    const raw = fs.readFileSync(file, 'utf8');
    if (raw.includes('\r')) errors.push(`${rel}: contains CRLF line endings (OpenWrt check_crlf requires LF only)`);
  }

  const makefile = fs.readFileSync(makefilePath, 'utf8').replace(/\r\n/g, '\n');

  // 2. OpenWrt Makefile metadata (`CONTRIBUTING.md`, `formalities.json` check_openwrt_meta / check_pkg_version / check_pkg_release).
  if (/Copyright.*OpenWrt/i.test(makefile.split('\n').slice(0, 12).join('\n')))
    errors.push('Makefile: copyright header must not assign copyright to OpenWrt');

  const pkgName = makeVar(makefile, 'PKG_NAME');
  const pkgVersion = makeVar(makefile, 'PKG_VERSION');
  const pkgRelease = makeVar(makefile, 'PKG_RELEASE');
  const pkgSource = makeVar(makefile, 'PKG_SOURCE');
  const pkgSourceUrl = makeVar(makefile, 'PKG_SOURCE_URL');
  const pkgHash = makeVar(makefile, 'PKG_HASH');
  const pkgMaintainer = makeVar(makefile, 'PKG_MAINTAINER');
  const pkgLicense = makeVar(makefile, 'PKG_LICENSE');
  const pkgLicenseFiles = makeVar(makefile, 'PKG_LICENSE_FILES');

  if (pkgName !== 'flab-ui') errors.push(`Makefile: PKG_NAME must be 'flab-ui', got ${JSON.stringify(pkgName)}`);
  if (!pkgVersion || !/^\d+\.\d+\.\d+$/.test(pkgVersion)) errors.push(`Makefile: PKG_VERSION must be x.y.z, got ${JSON.stringify(pkgVersion)}`);
  if (!pkgRelease || !/^[1-9]\d*$/.test(pkgRelease)) errors.push(`Makefile: PKG_RELEASE must be a positive integer, got ${JSON.stringify(pkgRelease)}`);
  if (!pkgSource || !/\.(tar\.xz|tar\.bz2|tar\.gz|tgz|zip)$/.test(pkgSource)) errors.push(`Makefile: PKG_SOURCE must name a compressed archive, got ${JSON.stringify(pkgSource)}`);
  if (pkgSource && !pkgSource.endsWith('.tar.xz'))
    warnings.push(`Makefile: PKG_SOURCE uses ${path.extname(pkgSource)} (${pkgSource}); CONTRIBUTING.md prefers .tar.xz first`);
  if (!pkgSourceUrl || !/^(https|file):\/\//.test(pkgSourceUrl) || /\blatest\b|\/heads\//i.test(pkgSourceUrl))
    errors.push(`Makefile: PKG_SOURCE_URL must be an immutable https:// archive URL, got ${JSON.stringify(pkgSourceUrl)}`);
  if (!pkgHash || !/^[0-9a-f]{64}$/.test(pkgHash))
    errors.push(`Makefile: PKG_HASH must be a 64-character lowercase SHA-256 hex digest, got ${JSON.stringify(pkgHash)}`);
  if (!pkgMaintainer || !/^\S+\s+\S+.*<[^@\s>]+@[^@\s>]+>$/.test(pkgMaintainer) || /@users\.noreply\.github\.com>/i.test(pkgMaintainer))
    errors.push(`Makefile: PKG_MAINTAINER must be 'Real Name <email>' (non-noreply), got ${JSON.stringify(pkgMaintainer)}`);
  if (pkgLicense !== 'MIT') errors.push(`Makefile: PKG_LICENSE must be SPDX 'MIT', got ${JSON.stringify(pkgLicense)}`);
  if (pkgLicenseFiles !== 'LICENSE www/LICENSE')
    errors.push(`Makefile: PKG_LICENSE_FILES must be 'LICENSE www/LICENSE', got ${JSON.stringify(pkgLicenseFiles)}`);

  // 3. Avoid reuse of $(PKG_NAME) in define, call and eval lines (`llm-review-rules.md`).
  const lines = makefile.split('\n');
  lines.forEach((line, idx) => {
    if ((/^define\s/.test(line) || /\$\((?:call|eval)\b/.test(line)) && /\$(?:\(PKG_NAME\)|\{PKG_NAME\})/.test(line))
      errors.push(`Makefile:${idx + 1}: do not reuse $(PKG_NAME) in define, call or eval lines`);
  });

  // 4. OpenWrt integration files must come from ./files/, never $(PKG_BUILD_DIR) (`CONTRIBUTING.md`).
  lines.forEach((line, idx) => {
    if (/\$\(PKG_BUILD_DIR\).*(?:acl\.d|init\.d|uci-defaults|hotplug\.d|\/etc\/config)/.test(line))
      errors.push(`Makefile:${idx + 1}: OpenWrt integration files (ACLs, init.d, uci-defaults, hotplug.d, config) must be installed from ./files/, not $(PKG_BUILD_DIR)`);
  });

  // 5. Makefile block indentation rules (`llm-review-rules.md` "Makefile indentation" + "Configuration Files").
  // Identify macro defines assigned to preinst/postinst/prerm/postrm so their verbatim bodies are checked for 0 indentation too.
  const scriptletMacros = new Set(
    [...makefile.matchAll(/^Package\/[^/]+\/(?:preinst|postinst|prerm|postrm)\s*=\s*\$\(([^)]+)\)/gm)].map(m => m[1].trim()),
  );
  for (let i = 0; i < lines.length; i++) {
    const open = /^define\s+(\S+)\s*$/.exec(lines[i]);
    if (!open) continue;
    const blockName = open[1];
    const startLine = i + 1;
    const body = [];
    for (i++; i < lines.length && lines[i] !== 'endef'; i++) body.push({ text: lines[i], lineNo: i + 1 });
    if (i >= lines.length) {
      errors.push(`Makefile:${startLine}: unclosed 'define ${blockName}' block`);
      break;
    }
    const isConffiles = /^Package\/[^/]+\/conffiles$/.test(blockName);
    const isScriptlet = /^Package\/[^/]+\/(?:preinst|postinst|prerm|postrm)$/.test(blockName) || scriptletMacros.has(blockName);
    const isRecipe = /^Build\//.test(blockName) || /^Install\//.test(blockName) || /^Package\/[^/]+\/install$/.test(blockName);
    const isMeta = /^Package\/[^/]+$/.test(blockName) || blockName === 'Package/flab-ui/Default';

    if (isConffiles || isScriptlet) {
      for (const { text, lineNo } of body) {
        if (!text) continue;
        if (/^[ \t]/.test(text))
          errors.push(`Makefile:${lineNo}: '${blockName}' is emitted verbatim into a control script/file and must have no leading indentation`);
        if (isConffiles && !text.startsWith('/'))
          errors.push(`Makefile:${lineNo}: conffiles entries must be absolute paths starting with '/'`);
      }
    } else if (isRecipe) {
      for (const { text, lineNo } of body) {
        if (!text || text.startsWith('#')) continue;
        if (!text.startsWith('\t'))
          errors.push(`Makefile:${lineNo}: recipe line inside 'define ${blockName}' must be indented with a tab`);
      }
    } else if (isMeta) {
      for (let j = 0; j < body.length; j++) {
        const { text, lineNo } = body[j];
        const prevContinued = j > 0 && body[j - 1].text.endsWith('\\');
        if (!text || prevContinued) continue;
        if (!/^  \S/.test(text))
          errors.push(`Makefile:${lineNo}: metadata line inside 'define ${blockName}' should be indented with two spaces`);
      }
    }
  }

  // 6. Patches check (`CONTRIBUTING.md` "Patches" + `formalities.json` check_patch_headers).
  const patchesDir = path.join(packageDir, 'patches');
  for (const patchFile of walkFiles(patchesDir)) {
    const rel = path.relative(packageDir, patchFile).replaceAll('\\', '/');
    const patch = fs.readFileSync(patchFile, 'utf8');
    if (!/^From [0-9a-f]{40} Mon Sep 17 00:00:00 2001\nFrom: .+\nDate: .+\nSubject: /m.test(patch))
      errors.push(`${rel}: patch lacks required 4-line 'git am' header (From hash / From: / Date: / Subject:)`);
    if (!/^Signed-off-by: \S+\s+\S+ <[^@\s>]+@[^@\s>]+>/m.test(patch))
      errors.push(`${rel}: patch lacks a Signed-off-by line`);
  }

  // 7. Defined & built packages.
  const hasBaseDef = /^define Package\/flab-ui-base\s*$/m.test(makefile);
  const hasMetaDef = /^define Package\/flab-ui\s*$/m.test(makefile);
  if (!hasBaseDef) errors.push("Makefile: missing 'define Package/flab-ui-base'");
  if (!allowSubset && !hasMetaDef) errors.push("Makefile: missing 'define Package/flab-ui' metapackage");

  const definedMods = [...makefile.matchAll(/^define Package\/flab-ui-mod-([a-z0-9-]+)\s*$/gm)].map(m => m[1]).sort();
  const definedI18n = [...makefile.matchAll(/^define Package\/flab-ui-i18n-([a-z0-9-]+)\s*$/gm)].map(m => m[1]).sort();
  const builtPackages = new Set([...makefile.matchAll(/^\$\(eval \$\(call BuildPackage,([a-z0-9-]+)\)\)\s*$/gm)].map(m => m[1]));
  const expectedPackages = [
    ...(hasBaseDef ? ['flab-ui-base'] : []),
    ...(hasMetaDef ? ['flab-ui'] : []),
    ...definedMods.map(m => `flab-ui-mod-${m}`),
    ...definedI18n.map(l => `flab-ui-i18n-${l}`),
  ];
  for (const pkg of expectedPackages) {
    if (!builtPackages.has(pkg)) errors.push(`Makefile: defined package '${pkg}' has no BuildPackage call`);
  }
  for (const pkg of builtPackages) {
    if (!expectedPackages.includes(pkg)) errors.push(`Makefile: BuildPackage '${pkg}' has no matching define Package/${pkg}`);
  }

  // 8. `test.sh` checks (`CONTRIBUTING.md`, `llm-review-rules.md`, `test_entrypoint.sh`).
  const testShPath = path.join(packageDir, 'test.sh');
  if (!fs.existsSync(testShPath)) {
    errors.push('Missing test.sh next to Makefile');
  } else {
    const testSh = fs.readFileSync(testShPath, 'utf8').replace(/\r\n/g, '\n');
    if (!testSh.startsWith('#!/bin/sh\n')) errors.push('test.sh: must start with #!/bin/sh');
    if (!/^#\s*shellcheck\s+shell=busybox$/m.test(testSh))
      warnings.push('test.sh: add "# shellcheck shell=busybox" so OpenWrt shellcheck validates BusyBox ash syntax');
    const codeLines = testSh.split('\n').filter(l => !l.trim().startsWith('#'));
    if (codeLines.some(l => /\bgrep\b[^|;\n]*(?:\s-[A-Za-z]*q|--quiet\b)/.test(l)))
      errors.push('test.sh: do not use grep -q / --quiet (llm-review-rules.md requires visible match output in CI logs)');
    // One branch may test every module package (`flab-ui-mod-*)`) or catalog (`flab-ui-i18n-*)`).
    const globs = ['flab-ui-mod-', 'flab-ui-i18n-'].filter(prefix => new RegExp(`(^|\\n|\\|)\\s*${prefix}\\*\\s*\\)`).test(testSh));
    for (const pkg of expectedPackages) {
      if (globs.some(prefix => pkg.startsWith(prefix))) continue;
      const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!new RegExp(`(^|\\n|\\|)\\s*${escaped}\\s*\\)`).test(testSh))
        errors.push(`test.sh: missing case branch for package '${pkg}'`);
    }
    for (const m of testSh.matchAll(/(?:^|\n|\|)\s*(flab-ui(?:-[a-z0-9-]+)?)\s*\)/g)) {
      if (!expectedPackages.includes(m[1]))
        errors.push(`test.sh: case branch '${m[1]}' is not built by Makefile`);
    }
    if (!/\n\*\)\s*\n[\s\S]*?\bexit\s+1\b/.test(testSh))
      errors.push('test.sh: missing "*) ... exit 1 ;;" catch-all branch for unknown subpackages (CONTRIBUTING.md)');
  }

  // 9. ACL JSON validity and source-tree alignment when `sourceRoot` is supplied.
  const feedAclDir = path.join(packageDir, 'files', 'usr', 'share', 'rpcd', 'acl.d');
  const feedAcls = fs.existsSync(feedAclDir) ? fs.readdirSync(feedAclDir).filter(f => f.endsWith('.json')).sort() : [];
  for (const acl of feedAcls) {
    try { JSON.parse(fs.readFileSync(path.join(feedAclDir, acl), 'utf8')); }
    catch (e) { errors.push(`files/usr/share/rpcd/acl.d/${acl}: invalid JSON (${e.message})`); }
  }

  if (sourceRoot) {
    const words = (matches, group) => matches.flatMap(m => m[group].trim().split(/\s+/)).filter(Boolean);
    const backendCalls = [...makefile.matchAll(/Install\/FlabBackend,\$\(1\),([^,]*),([^)]*)\)/g)];
    const frontendCalls = [...makefile.matchAll(/Install\/FlabFrontend,\$\(1\),([^,]*),([^)]*)\)/g)];
    const installedPlugins = new Set([
      ...[...makefile.matchAll(/rpcd\/ucode\/flab\.([A-Za-z0-9_-]+)\.uc/g)].map(m => m[1]),
      ...words(backendCalls, 1),
    ]);
    const installedAcls = new Set([
      ...[...makefile.matchAll(/acl\.d\/flab-([A-Za-z0-9_-]+)\.json/g)].map(m => m[1]),
      ...words(backendCalls, 2),
    ]);
    const installedPages = new Set([
      ...[...makefile.matchAll(/www\/js\/pages\/([A-Za-z0-9_-]+)\//g)].map(m => m[1]),
      ...words(frontendCalls, 1),
    ]);
    const installedCss = new Set([...makefile.matchAll(/www\/css\/([A-Za-z0-9_-]+\.css)/g)].map(m => m[1]));
    const installedManifests = new Set(words(frontendCalls, 2));
    const metaBlock = /define Package\/flab-ui\n([\s\S]*?)\nendef/.exec(makefile)?.[1] ?? '';
    const metaDeps = new Set([...metaBlock.matchAll(/\+flab-ui-mod-([a-z0-9-]+)/g)].map(m => m[1]));

    const srcAclDir = path.join(sourceRoot, 'rpcd', 'acl.d');
    const srcAcls = fs.readdirSync(srcAclDir).filter(f => /^flab-.*\.json$/.test(f)).sort();
    const expectedAclFiles = allowSubset ? [...installedAcls].sort().map(a => `flab-${a}.json`) : srcAcls;
    for (const acl of expectedAclFiles) {
      const srcFile = path.join(srcAclDir, acl);
      const feedFile = path.join(feedAclDir, acl);
      if (!fs.existsSync(srcFile)) { errors.push(`Makefile references nonexistent ACL fragment '${acl}'`); continue; }
      if (!fs.existsSync(feedFile)) { errors.push(`ACL file ${acl} is missing from files/usr/share/rpcd/acl.d/`); continue; }
      const a = fs.readFileSync(srcFile, 'utf8').replace(/\r\n/g, '\n').trimEnd();
      const b = fs.readFileSync(feedFile, 'utf8').replace(/\r\n/g, '\n').trimEnd();
      if (a !== b) errors.push(`ACL file ${acl} in files/ differs from rpcd/acl.d/${acl}`);
    }
    for (const acl of feedAcls) {
      if (!expectedAclFiles.includes(acl))
        errors.push(`Unreferenced or stale ACL file ${acl} in files/usr/share/rpcd/acl.d/`);
    }

    const srcPlugins = fs.readdirSync(path.join(sourceRoot, 'rpcd', 'ucode'))
      .filter(f => /^flab\..+\.uc$/.test(f)).map(f => f.slice(5, -3));
    const srcAclNames = srcAcls.map(f => f.slice(5, -5));
    const srcPages = fs.readdirSync(path.join(sourceRoot, 'www', 'js', 'pages'), { withFileTypes: true })
      .filter(e => e.isDirectory()).map(e => e.name);
    const srcCss = fs.readdirSync(path.join(sourceRoot, 'www', 'css')).filter(f => f.endsWith('.css'));
    const srcManifests = fs.readdirSync(path.join(sourceRoot, 'www', 'modules'))
      .filter(f => f.endsWith('.json')).map(f => f.slice(0, -5));

    const compareSet = (label, have, installed) => {
      for (const x of have) if (!installed.has(x)) errors.push(`Makefile does not install ${label} '${x}'`);
      for (const x of installed) if (!have.includes(x)) errors.push(`Makefile references nonexistent ${label} '${x}'`);
    };

    if (!allowSubset) {
      compareSet('rpcd plugin', srcPlugins, installedPlugins);
      compareSet('ACL fragment', srcAclNames, installedAcls);
      compareSet('page directory', srcPages, installedPages);
      compareSet('stylesheet', srcCss, installedCss);
      compareSet('module manifest', srcManifests, installedManifests);
      compareSet('module package definition', srcManifests, new Set(definedMods));
      compareSet('metapackage dependency', definedMods, metaDeps);
    } else {
      // Subset mode: base assets must be present, every referenced item must exist in sourceRoot,
      // and each included module must install its manifest, its declared page directories, and its plugin ACL pairs.
      compareSet('stylesheet', srcCss, installedCss);
      for (const basePage of ['overview', 'settings'])
        if (!installedPages.has(basePage)) errors.push(`Makefile does not install base page directory '${basePage}'`);
      for (const basePlugin of ['system', 'sensors'])
        if (!installedPlugins.has(basePlugin)) errors.push(`Makefile does not install base rpcd plugin '${basePlugin}'`);
      for (const baseAcl of ['base', 'system', 'sensors', 'settings'])
        if (!installedAcls.has(baseAcl)) errors.push(`Makefile does not install base ACL fragment '${baseAcl}'`);

      for (const p of installedPlugins) {
        if (!srcPlugins.includes(p)) errors.push(`Makefile references nonexistent rpcd plugin '${p}'`);
        if (!installedAcls.has(p)) errors.push(`Makefile installs plugin 'flab.${p}.uc' without ACL 'flab-${p}.json'`);
      }
      for (const a of installedAcls)
        if (!srcAclNames.includes(a)) errors.push(`Makefile references nonexistent ACL fragment '${a}'`);
      for (const pg of installedPages)
        if (!srcPages.includes(pg)) errors.push(`Makefile references nonexistent page directory '${pg}'`);
      for (const m of definedMods) {
        if (!srcManifests.includes(m)) {
          errors.push(`Makefile references nonexistent module manifest '${m}'`);
          continue;
        }
        if (!installedManifests.has(m))
          errors.push(`Makefile defines 'flab-ui-mod-${m}' without installing manifest '${m}.json'`);
        const modJson = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'www', 'modules', `${m}.json`), 'utf8'));
        for (const entry of modJson.entries ?? []) {
          const pageDir = /^\.\/([a-z0-9-]+)\/index\.js$/.exec(entry.module ?? '')?.[1];
          if (pageDir && !installedPages.has(pageDir))
            errors.push(`Makefile defines 'flab-ui-mod-${m}' without installing page directory '${pageDir}'`);
        }
      }
      for (const m of installedManifests)
        if (!definedMods.includes(m)) errors.push(`Makefile installs manifest '${m}.json' without defining 'flab-ui-mod-${m}'`);
      if (hasMetaDef)
        compareSet('metapackage dependency', definedMods, metaDeps);
    }

    // Per-package cross-page ES import and ACL ubus-object reachability:
    // - Every `../<otherPage>/` import inside a package's installed page directories must be installed by that package
    //   or one of its transitive `+flab-ui-*` DEPENDS.
    // - Every `flab.<plugin>` or `rpcd-mod-*` ubus object granted by a package's ACL fragments must be provided by that
    //   package or its transitive DEPENDS.
    const RPCD_OBJECT_PACKAGES = {
      file: 'rpcd-mod-file',
      iwinfo: 'rpcd-mod-iwinfo',
      luci: 'rpcd-mod-luci',
      rpcsys: 'rpcd-mod-rpcsys',
    };
    const pagesByPkg = new Map();
    const pluginsByPkg = new Map();
    const aclsByPkg = new Map();
    const flabDepsByPkg = new Map();
    const extDepsByPkg = new Map();
    for (const pkg of ['flab-ui-base', ...definedMods.map(m => `flab-ui-mod-${m}`)]) {
      const defBody = new RegExp(`define Package/${pkg}\\n([\\s\\S]*?)\\nendef`).exec(makefile)?.[1] ?? '';
      const allDeps = [...defBody.matchAll(/\+([a-z0-9-]+)/g)].map(m => m[1]);
      flabDepsByPkg.set(pkg, allDeps.filter(d => d.startsWith('flab-ui')));
      extDepsByPkg.set(pkg, new Set(allDeps));
      const instBody = new RegExp(`define Package/${pkg}/install\\n([\\s\\S]*?)\\nendef`).exec(makefile)?.[1] ?? '';
      const feCalls = [...instBody.matchAll(/Install\/FlabFrontend,\$\(1\),([^,]*),([^)]*)\)/g)];
      const beCalls = [...instBody.matchAll(/Install\/FlabBackend,\$\(1\),([^,]*),([^)]*)\)/g)];
      pagesByPkg.set(pkg, new Set([
        ...[...instBody.matchAll(/www\/js\/pages\/([A-Za-z0-9_-]+)\//g)].map(m => m[1]),
        ...words(feCalls, 1),
      ]));
      pluginsByPkg.set(pkg, new Set([
        ...[...instBody.matchAll(/rpcd\/ucode\/flab\.([A-Za-z0-9_-]+)\.uc/g)].map(m => m[1]),
        ...words(beCalls, 1),
      ]));
      aclsByPkg.set(pkg, new Set([
        ...[...instBody.matchAll(/acl\.d\/flab-([A-Za-z0-9_-]+)\.json/g)].map(m => m[1]),
        ...words(beCalls, 2),
      ]));
    }
    const walkPkgDeps = pkg => {
      const seen = new Set();
      const visit = cur => {
        if (seen.has(cur)) return;
        seen.add(cur);
        for (const dep of flabDepsByPkg.get(cur) ?? []) visit(dep);
      };
      visit(pkg);
      return seen;
    };
    for (const [pkg, pkgPages] of pagesByPkg.entries()) {
      const closure = walkPkgDeps(pkg);
      const availPages = new Set([...closure].flatMap(q => [...(pagesByPkg.get(q) ?? [])]));
      const availPlugins = new Set([...closure].flatMap(q => [...(pluginsByPkg.get(q) ?? [])]));
      const availExtDeps = new Set([...closure].flatMap(q => [...(extDepsByPkg.get(q) ?? [])]));
      for (const pg of pkgPages) {
        const pgDir = path.join(sourceRoot, 'www', 'js', 'pages', pg);
        for (const jsFile of walkFiles(pgDir).filter(f => f.endsWith('.js'))) {
          const jsText = fs.readFileSync(jsFile, 'utf8');
          for (const im of jsText.matchAll(/\bfrom\s+['"]\.\.\/([a-z0-9-]+)\//g)) {
            if (!availPages.has(im[1]))
              errors.push(`Makefile: '${pkg}' page '${pg}' imports '../${im[1]}/', which is not installed by '${pkg}' or its DEPENDS`);
          }
        }
      }
      for (const aclName of aclsByPkg.get(pkg) ?? []) {
        const aclFile = path.join(srcAclDir, `flab-${aclName}.json`);
        if (!fs.existsSync(aclFile)) continue;
        const aclObj = JSON.parse(fs.readFileSync(aclFile, 'utf8'));
        const ubusObjects = new Set();
        for (const group of Object.values(aclObj)) {
          for (const obj of Object.keys(group.read?.ubus ?? {})) ubusObjects.add(obj);
          for (const obj of Object.keys(group.write?.ubus ?? {})) ubusObjects.add(obj);
        }
        for (const obj of ubusObjects) {
          if (obj.startsWith('flab.')) {
            const pName = obj.slice(5);
            if (!availPlugins.has(pName))
              errors.push(`Makefile: '${pkg}' ACL 'flab-${aclName}.json' grants '${obj}', which is not installed by '${pkg}' or its DEPENDS`);
          } else if (RPCD_OBJECT_PACKAGES[obj] && !availExtDeps.has(RPCD_OBJECT_PACKAGES[obj])) {
            errors.push(`Makefile: '${pkg}' ACL 'flab-${aclName}.json' grants ubus '${obj}', so DEPENDS needs '+${RPCD_OBJECT_PACKAGES[obj]}'`);
          }
        }
      }
    }

    // Every native ucode module imported by shipped rpcd code must be declared in Package/flab-ui-base DEPENDS.
    const baseBlock = /define Package\/flab-ui-base\n([\s\S]*?)\nendef/.exec(makefile)?.[1] ?? '';
    const baseUcodeMods = new Set([...baseBlock.matchAll(/\+ucode-mod-([a-z0-9-]+)/g)].map(m => m[1]));
    const importedUcodeMods = new Set();
    const ucFilesToScan = [
      ...walkFiles(path.join(sourceRoot, 'rpcd', 'lib')).filter(f => f.endsWith('.uc')),
      ...(allowSubset
        ? [...installedPlugins].map(p => path.join(sourceRoot, 'rpcd', 'ucode', `flab.${p}.uc`)).filter(f => fs.existsSync(f))
        : walkFiles(path.join(sourceRoot, 'rpcd', 'ucode')).filter(f => f.endsWith('.uc'))),
    ];
    for (const ucFile of ucFilesToScan) {
      const ucText = fs.readFileSync(ucFile, 'utf8');
      for (const m of ucText.matchAll(/^\s*import\s+[^\n;]*?\bfrom\s+['"]([a-z0-9_-]+)['"]/gm))
        importedUcodeMods.add(m[1]);
    }
    for (const mod of [...importedUcodeMods].sort()) {
      if (!baseUcodeMods.has(mod))
        errors.push(`Makefile: Package/flab-ui-base DEPENDS is missing '+ucode-mod-${mod}' (imported in rpcd/)`);
    }

    const canonicalTestSh = path.join(sourceRoot, 'tools', 'package-test.sh');
    if (strictTestSync && !allowSubset && fs.existsSync(canonicalTestSh) && fs.existsSync(testShPath)) {
      const a = fs.readFileSync(canonicalTestSh, 'utf8').replace(/\r\n/g, '\n').trimEnd();
      const b = fs.readFileSync(testShPath, 'utf8').replace(/\r\n/g, '\n').trimEnd();
      if (a !== b) errors.push('test.sh differs from tools/package-test.sh');
    }
  }

  return { errors, warnings };
}

// Validates parsed commit objects against OpenWrt's `check_formalities.sh` and `AI_POLICY.md`.
// Each commit is { hash, parents: string[], authorName, authorEmail, committerName, committerEmail, subject, body }.
// `requireSignoff: false` is for a candidate its author has not signed yet: AI_POLICY.md lets only them add the line.
export function checkCommitObjects(commits, { requireSignoff = true } = {}) {
  const errors = [];
  const warnings = [];
  if (!commits.length) {
    warnings.push('No commits in range to check.');
    return { errors, warnings };
  }
  for (const c of commits) {
    const tag = c.hash.slice(0, 10);
    if (c.parents.length > 1) errors.push(`${tag}: merge commits are rejected by OpenWrt FormalityCheck`);

    for (const [role, name, email] of [
      ['Author', c.authorName, c.authorEmail],
      ['Committer', c.committerName, c.committerEmail],
    ]) {
      if (!name || !/\S+/.test(name)) errors.push(`${tag}: ${role} name is empty`);
      else if (!/\S+\s+\S+/.test(name)) warnings.push(`${tag}: ${role} name '${name}' looks like a single-word handle/bot instead of 'Firstname Lastname'`);
      if (/\[bot\]/i.test(name)) errors.push(`${tag}: ${role} '${name}' is a bot account (rejected by OpenWrt FormalityCheck and AI_POLICY.md)`);
      if (!email || /@users\.noreply\.github\.com$/i.test(email) || /^noreply@/i.test(email))
        errors.push(`${tag}: ${role} email '<${email}>' is a GitHub/noreply address (rejected by check_noreply_email)`);
    }

    if (!/^([0-9A-Za-z,+/._-]+: )+[a-z]/.test(c.subject)) {
      errors.push(`${tag}: subject '${c.subject}' must start with '<package>: ' followed by a lowercase word`);
    }
    if (c.subject.endsWith('.')) errors.push(`${tag}: subject must not end with a period`);
    if (c.subject.length > MAX_SUBJECT_HARD)
      errors.push(`${tag}: subject length ${c.subject.length} exceeds hard limit of ${MAX_SUBJECT_HARD} characters`);
    else if (c.subject.length > MAX_SUBJECT_SOFT)
      warnings.push(`${tag}: subject length ${c.subject.length} exceeds recommended ${MAX_SUBJECT_SOFT} characters`);

    const bodyLines = (c.body ?? '').replace(/\r\n/g, '\n').split('\n');
    // Git's %b includes a trailing empty string after the final newline; ignore that trailing empty element.
    if (bodyLines.at(-1) === '') bodyLines.pop();
    bodyLines.forEach((line, idx) => {
      if (line.length > MAX_BODY_LINE)
        warnings.push(`${tag}: commit body line ${idx + 1} is ${line.length} chars (max ${MAX_BODY_LINE})`);
    });

    const expectedSob = `Signed-off-by: ${c.authorName} <${c.authorEmail}>`;
    if (requireSignoff && !bodyLines.some(l => l.trim() === expectedSob))
      errors.push(`${tag}: missing matching '${expectedSob}'`);
    if (bodyLines.some(l => /Signed-off-by:.*@users\.noreply\.github\.com/i.test(l)))
      errors.push(`${tag}: Signed-off-by cannot use a GitHub noreply email`);
    const nonSobLines = bodyLines.filter(l => !l.startsWith('Signed-off-by:') && l.trim() !== '');
    if (!nonSobLines.length)
      errors.push(`${tag}: commit body is empty (describe what changes and why)`);
    if (TOOL_TRAILER_RE.test(c.body ?? ''))
      errors.push(`${tag}: commit body contains a tool/AI trailer (forbidden by openwrt/packages AI_POLICY.md; disclose LLM usage in the PR description instead)`);
    if (SESSION_URL_RE.test(c.body ?? ''))
      errors.push(`${tag}: commit body links to a chat/agent session (forbidden by openwrt/packages AI_POLICY.md)`);
  }
  return { errors, warnings };
}

// Reads the commits of `range` in `repoDir` as the objects checkCommitObjects() takes.
export function readGitCommits(repoDir, range) {
  const run = args => {
    const r = spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' });
    if (r.error || r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.error?.message}`);
    return r.stdout;
  };
  const shas = run(['rev-list', range]).trim().split('\n').filter(Boolean);
  return shas.map(hash => {
    const raw = run(['show', '-s', '--format=%H%x00%P%x00%aN%x00%aE%x00%cN%x00%cE%x00%s%x00%b', hash]);
    const [h, parents, authorName, authorEmail, committerName, committerEmail, subject, body] = raw.split('\0');
    return {
      hash: h,
      parents: parents.trim() ? parents.trim().split(/\s+/) : [],
      authorName, authorEmail, committerName, committerEmail, subject, body: body ?? '',
    };
  });
}

// Extracts the `## <version>` release-notes section from a markdown changelog file; throws when absent or empty.
export function extractReleaseNotes(notesPath, version) {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version ?? ''))
    throw new Error(`Invalid release version: '${version}'`);
  const text = fs.readFileSync(notesPath, 'utf8').replace(/\r\n/g, '\n');
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^## ${escaped}(?:[ \\t][^\\n]*)?\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(text);
  if (!match)
    throw new Error(`${notesPath} has no '## ${version}' section`);
  const body = match[1].trim();
  if (!body)
    throw new Error(`'## ${version}' section in ${notesPath} is empty`);
  return body;
}

// Stages `admin/flab-ui` (the generated Makefile, LF `files/usr/share/rpcd/acl.d/flab-*.json`, and `0755` `test.sh`) from
// `sourceRoot`. Without `version` or `hash`, the ones of the Makefile already there are kept.
export function stageFeed({ packageDir, sourceRoot, version = null, hash = null }) {
  if (!sourceRoot) throw new Error('--stage requires --source <flab-ui-repo>');
  const makefilePath = path.join(packageDir, 'Makefile');
  const old = fs.existsSync(makefilePath) ? fs.readFileSync(makefilePath, 'utf8').replace(/\r\n/g, '\n') : '';
  const kept = { version: version ?? makeVar(old, 'PKG_VERSION'), hash: hash ?? makeVar(old, 'PKG_HASH') };
  if (!kept.version || !kept.hash) throw new Error(`--stage needs --version and --hash, or a ${makefilePath} that has them`);
  fs.mkdirSync(packageDir, { recursive: true });
  fs.writeFileSync(makefilePath, renderMakefile({ sourceRoot, ...kept }), 'utf8');

  const dstAclDir = path.join(packageDir, 'files', 'usr', 'share', 'rpcd', 'acl.d');
  fs.mkdirSync(dstAclDir, { recursive: true });
  for (const old of fs.readdirSync(dstAclDir).filter(f => /^flab-.*\.json$/.test(f)))
    fs.unlinkSync(path.join(dstAclDir, old));
  const srcAclDir = path.join(sourceRoot, 'rpcd', 'acl.d');
  for (const acl of fs.readdirSync(srcAclDir).filter(f => /^flab-.*\.json$/.test(f)).sort()) {
    const aclText = fs.readFileSync(path.join(srcAclDir, acl), 'utf8').replace(/\r\n/g, '\n');
    fs.writeFileSync(path.join(dstAclDir, acl), aclText, 'utf8');
  }

  const testShSrc = fs.readFileSync(path.join(sourceRoot, 'tools', 'package-test.sh'), 'utf8').replace(/\r\n/g, '\n');
  const testShDst = path.join(packageDir, 'test.sh');
  fs.writeFileSync(testShDst, testShSrc, { encoding: 'utf8', mode: 0o755 });
  fs.chmodSync(testShDst, 0o755);
}

// Builds a disposable git repository with one signed-off candidate commit for OpenWrt's `check_formalities.sh`.
// Validates the generated commit with `checkCommitObjects` and returns { baseSha, headSha }.
export function prepareFormalityRepo({ packageDir, outDir }) {
  const makefile = fs.readFileSync(path.join(packageDir, 'Makefile'), 'utf8').replace(/\r\n/g, '\n');
  const maintainer = makeVar(makefile, 'PKG_MAINTAINER') ?? '';
  const m = /^(.+?)\s+<([^@\s>]+@[^@\s>]+)>$/.exec(maintainer);
  if (!m) throw new Error(`Invalid PKG_MAINTAINER in Makefile: '${maintainer}'`);
  const [, name, email] = m;

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const git = gitArgs => {
    const r = spawnSync('git', ['-C', outDir, ...gitArgs], { encoding: 'utf8' });
    if (r.error || r.status !== 0)
      throw new Error(`git ${gitArgs.join(' ')} failed: ${r.error?.message ?? r.stderr}`);
    return r.stdout.trim();
  };
  git(['init', '--initial-branch=main', '--quiet']);
  git(['config', 'user.name', name]);
  git(['config', 'user.email', email]);
  git(['commit', '--allow-empty', '--quiet', '-m', 'base']);
  const baseSha = git(['rev-parse', 'HEAD']);

  const dstPkg = path.join(outDir, 'admin', 'flab-ui');
  fs.mkdirSync(path.dirname(dstPkg), { recursive: true });
  fs.cpSync(packageDir, dstPkg, { recursive: true });
  git(['add', 'admin/flab-ui']);
  git(['commit', '--quiet', '-m', `flab-ui: add new package\n\nLightweight OpenWrt web administration UI.\n\nSigned-off-by: ${name} <${email}>\n`]);
  const headSha = git(['rev-parse', 'HEAD']);

  const check = checkCommitObjects(readGitCommits(outDir, `${baseSha}..${headSha}`));
  if (check.errors.length)
    throw new Error(`Candidate formality commit failed: ${check.errors.join('; ')}`);
  return { baseSha, headSha };
}

// Computes expected `sha256sum -c` lines (`<sha256>  <target>`) for every shipped file in `tools/artifact-manifest.json`.
export function buildArtifactChecksums(sourceRoot) {
  const manifest = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'tools', 'artifact-manifest.json'), 'utf8'));
  const textExts = new Set(['.css', '.html', '.js', '.json', '.md', '.svg', '.uc', '']);
  const rows = [];
  for (const entry of manifest.entries) {
    const srcDir = path.join(sourceRoot, entry.source);
    const globRe = entry.glob ? new RegExp(`^${entry.glob.replaceAll('.', '\\.').replaceAll('*', '.*')}$`) : null;
    for (const full of walkFiles(srcDir)) {
      if (globRe && !globRe.test(path.basename(full))) continue;
      const rel = path.relative(srcDir, full).replaceAll('\\', '/');
      const target = `${entry.target.replace(/\/$/, '')}/${rel}`;
      const ext = path.extname(full);
      const bytes = (target.startsWith('/usr/share/rpcd/acl.d/flab-') || textExts.has(ext))
        ? Buffer.from(fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n'), 'utf8')
        : fs.readFileSync(full);
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      rows.push({ target, line: `${sha}  ${target}` });
    }
  }
  rows.sort((a, b) => a.target.localeCompare(b.target));
  return rows.map(r => r.line).join('\n') + '\n';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const take = flag => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  const notesFile = take('--extract-notes');
  const version = take('--version');
  if (notesFile) {
    process.stdout.write(extractReleaseNotes(path.resolve(notesFile), version) + '\n');
    process.exit(0);
  }

  const checksumsOut = take('--write-artifact-checksums');
  const sourceArg = take('--source');
  if (checksumsOut && !take('--packages') && !take('--package-dir')) {
    if (!sourceArg) {
      console.error('--write-artifact-checksums requires --source <flab-ui-repo>');
      process.exit(2);
    }
    fs.writeFileSync(path.resolve(checksumsOut), buildArtifactChecksums(path.resolve(sourceArg)), 'utf8');
    process.exit(0);
  }

  const packagesRepo = take('--packages');
  const pkgDirArg = take('--package-dir');
  const commitRange = take('--commits');
  const hash = take('--hash');
  const formalityDir = take('--prepare-formalities');
  // --preview: would the package generated from the source pass? Stages into a temporary folder, with stand-in version and hash.
  const preview = args.includes('--preview');
  const doStage = preview || args.includes('--stage');
  const strictTestSync = args.includes('--strict-test-sync');
  const allowSubset = args.includes('--subset');

  const packageDir = preview ? fs.mkdtempSync(path.join(os.tmpdir(), 'flab-feed-preview-'))
    : pkgDirArg ? path.resolve(pkgDirArg)
    : packagesRepo ? path.resolve(packagesRepo, 'admin', 'flab-ui')
    : null;
  if (!packageDir) {
    console.error('Usage: node tools/check-openwrt-feed.mjs (--packages <packages-repo> | --preview) [--source <flab-ui-repo>] [--subset] [--stage] [--version <x.y.z>] [--hash <sha256>] [--commits <base..head>] [--strict-test-sync] [--prepare-formalities <tmp-repo>]');
    process.exit(2);
  }

  const resolvedSource = sourceArg ? path.resolve(sourceArg) : null;
  if (doStage)
    stageFeed({ packageDir, sourceRoot: resolvedSource, version: version ?? (preview ? '0.0.0' : null), hash: hash ?? (preview ? 'a'.repeat(64) : null) });
  if (checksumsOut && resolvedSource)
    fs.writeFileSync(path.resolve(checksumsOut), buildArtifactChecksums(resolvedSource), 'utf8');

  const feed = checkFeed({ packageDir, sourceRoot: resolvedSource, strictTestSync: strictTestSync || doStage, allowSubset });
  if (preview) fs.rmSync(packageDir, { recursive: true, force: true });
  const commits = commitRange && packagesRepo
    ? checkCommitObjects(readGitCommits(path.resolve(packagesRepo), commitRange), { requireSignoff: !args.includes('--unsigned') })
    : { errors: [], warnings: [] };

  for (const w of [...feed.warnings, ...commits.warnings]) console.warn(`WARN  ${w}`);
  for (const e of [...feed.errors, ...commits.errors]) console.error(`FAIL  ${e}`);
  if (feed.errors.length || commits.errors.length) {
    console.error(`${feed.errors.length + commits.errors.length} OpenWrt formality check(s) failed.`);
    process.exit(1);
  }

  const shas = formalityDir ? prepareFormalityRepo({ packageDir, outDir: path.resolve(formalityDir) }) : null;
  console.log(`PASS OpenWrt feed and formality checks (${feed.warnings.length + commits.warnings.length} warning(s))`);
  if (shas) console.log(`FORMALITY_SHAS=${shas.baseSha} ${shas.headSha}`);
}
