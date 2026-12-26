// Unit tests for tools/check-openwrt-feed.mjs: verifies OpenWrt CONTRIBUTING.md, AI_POLICY.md,
// formalities.json and llm-review-rules.md checks against synthetic valid and invalid package/commit inputs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildArtifactChecksums,
  checkCommitObjects,
  checkFeed,
  extractReleaseNotes,
  prepareFormalityRepo,
  stageFeed,
} from '../../tools/check-openwrt-feed.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const canonicalTestSh = fs.readFileSync(path.join(root, 'tools', 'package-test.sh'), 'utf8');

function buildValidPackage(dir) {
  const aclDir = path.join(dir, 'files', 'usr', 'share', 'rpcd', 'acl.d');
  fs.mkdirSync(aclDir, { recursive: true });
  for (const f of fs.readdirSync(path.join(root, 'rpcd', 'acl.d')).filter(n => n.endsWith('.json'))) {
    const content = fs.readFileSync(path.join(root, 'rpcd', 'acl.d', f), 'utf8').replace(/\r\n/g, '\n');
    fs.writeFileSync(path.join(aclDir, f), content);
  }
  fs.writeFileSync(path.join(dir, 'test.sh'), canonicalTestSh.replace(/\r\n/g, '\n'));

  const modules = fs.readdirSync(path.join(root, 'www', 'modules')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort();
  const extraDeps = {
    dhcp: ' +flab-ui-mod-network +rpcd-mod-file',
    routing: ' +flab-ui-mod-network',
    traffic: ' +flab-ui-mod-network',
    wireless: ' +flab-ui-mod-network',
  };
  const modDefs = modules.map(m => [
    `define Package/flab-ui-mod-${m}`,
    '  $(Package/flab-ui/Default)',
    `  TITLE:=Flab UI ${m} module`,
    `  DEPENDS:=+flab-ui-base${extraDeps[m] ?? ''}`,
    'endef',
  ].join('\n')).join('\n\n');

  const postHooks = ['flab-ui-base', ...modules.map(m => `flab-ui-mod-${m}`)].flatMap(p => [
    `Package/${p}/postinst = $(Package/flab-ui/restart)`,
    `Package/${p}/postrm = $(Package/flab-ui/restart)`,
  ]).join('\n');

  const modInstalls = [
    ['network', 'network interfaces connected', 'network', 'network vlan'],
    ['wireless', 'radios wifi', 'radio wifi mesh', 'radio wifi mesh'],
    ['firewall', 'firewall', 'firewall', 'firewall'],
    ['vpn', 'ipsec wireguard', 'ipsec wireguard', 'ipsec wireguard'],
    ['dns', 'dns ddns', 'dns ddns', 'dns ddns'],
    ['routing', 'routing', 'routing bgp', 'routing bgp'],
    ['traffic', 'traffic', 'traffic', 'traffic'],
    ['toolbox', 'toolbox', 'diag', 'diag'],
    ['services', 'services', 'services', 'services'],
    ['logs', 'logs', 'logs', 'logs'],
    ['asterisk', 'asterisk', 'asterisk', 'asterisk'],
    ['ups', 'ups', 'ups', 'ups'],
    ['cloudflared', 'cloudflared', 'cloudflared', 'cloudflared'],
    ['squid', 'squid', 'squid', 'squid'],
    ['metrics', 'metrics', 'metrics', 'metrics'],
  ].map(([m, pages, plugins, acls]) => [
    `define Package/flab-ui-mod-${m}/install`,
    `\t$(call Install/FlabFrontend,$(1),${pages},${m})`,
    `\t$(call Install/FlabBackend,$(1),${plugins},${acls})`,
    'endef',
  ].join('\n')).join('\n\n');

  const makefile = [
    '#',
    '# Copyright (C) 2026 Marcello Formica',
    '#',
    'include $(TOPDIR)/rules.mk',
    '',
    'PKG_NAME:=flab-ui',
    'PKG_VERSION:=0.2.4',
    'PKG_RELEASE:=1',
    'PKG_SOURCE:=$(PKG_NAME)-$(PKG_VERSION).tar.xz',
    'PKG_SOURCE_URL:=https://github.com/formicalab/flab-ui/releases/download/v$(PKG_VERSION)',
    `PKG_HASH:=${'a'.repeat(64)}`,
    'PKG_MAINTAINER:=Marcello Formica <formicalab@live.it>',
    'PKG_LICENSE:=MIT',
    'PKG_LICENSE_FILES:=LICENSE www/LICENSE',
    '',
    'include $(INCLUDE_DIR)/package.mk',
    '',
    'define Package/flab-ui/Default',
    '  SECTION:=admin',
    '  CATEGORY:=Administration',
    '  PKGARCH:=all',
    'endef',
    '',
    'define Package/flab-ui-base',
    '  $(Package/flab-ui/Default)',
    '  TITLE:=Base shell',
    '  DEPENDS:=+rpcd +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-log +ucode-mod-ubus +ucode-mod-uci +ucode-mod-uloop +uhttpd +uhttpd-mod-ubus',
    'endef',
    '',
    modDefs,
    '',
    'define Package/flab-ui',
    '  $(Package/flab-ui/Default)',
    '  TITLE:=Metapackage',
    `  DEPENDS:=+flab-ui-base ${modules.map(m => `+flab-ui-mod-${m}`).join(' ')}`,
    'endef',
    '',
    'define Package/flab-ui/restart',
    '#!/bin/sh',
    '[ -n "$${IPKG_INSTROOT}" ] || [ ! -S /var/run/ubus/ubus.sock ] || /etc/init.d/rpcd restart',
    'exit 0',
    'endef',
    '',
    postHooks,
    '',
    'define Build/Compile',
    'endef',
    '',
    'define Package/flab-ui-base/install',
    '\t$(CP) $(PKG_BUILD_DIR)/www/js/pages/overview/. $(1)/www/flab/js/pages/overview/',
    '\t$(CP) $(PKG_BUILD_DIR)/www/js/pages/settings/. $(1)/www/flab/js/pages/settings/',
    '\t$(INSTALL_DATA) $(PKG_BUILD_DIR)/www/css/app.css $(1)/www/flab/css/',
    '\t$(INSTALL_DATA) $(PKG_BUILD_DIR)/rpcd/ucode/flab.system.uc $(PKG_BUILD_DIR)/rpcd/ucode/flab.sensors.uc $(PKG_BUILD_DIR)/rpcd/ucode/flab.backup.uc $(PKG_BUILD_DIR)/rpcd/ucode/flab.certs.uc $(1)/usr/share/rpcd/ucode/',
    '\t$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/flab-base.json ./files/usr/share/rpcd/acl.d/flab-system.json ./files/usr/share/rpcd/acl.d/flab-sensors.json ./files/usr/share/rpcd/acl.d/flab-settings.json ./files/usr/share/rpcd/acl.d/flab-acme.json ./files/usr/share/rpcd/acl.d/flab-backup.json ./files/usr/share/rpcd/acl.d/flab-certs.json $(1)/usr/share/rpcd/acl.d/',
    'endef',
    '',
    'define Install/FlabFrontend',
    '\t$(CP) $(foreach d,$(2),$(PKG_BUILD_DIR)/www/js/pages/$(d)) $(1)/www/flab/js/pages/',
    '\t$(INSTALL_DATA) $(PKG_BUILD_DIR)/www/modules/$(3).json $(1)/www/flab/modules/',
    'endef',
    '',
    'define Install/FlabBackend',
    '\t$(INSTALL_DATA) $(foreach p,$(2),$(PKG_BUILD_DIR)/rpcd/ucode/flab.$(p).uc) $(1)/usr/share/rpcd/ucode/',
    '\t$(INSTALL_DATA) $(foreach a,$(3),./files/usr/share/rpcd/acl.d/flab-$(a).json) $(1)/usr/share/rpcd/acl.d/',
    'endef',
    '',
    'define Package/flab-ui-mod-dhcp/install',
    '\t$(call Install/FlabFrontend,$(1),dhcp,dhcp)',
    '\t$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/flab-dhcp.json $(1)/usr/share/rpcd/acl.d/',
    'endef',
    '',
    modInstalls,
    '',
    'define Package/flab-ui-i18n-it',
    '  $(Package/flab-ui/Default)',
    '  TITLE:=Flab UI Italian (it-IT) translation',
    '  DEPENDS:=+flab-ui-base',
    'endef',
    '',
    'define Package/flab-ui-i18n-it/description',
    '  Italian (it-IT) language pack for flab-ui.',
    'endef',
    '',
    'define Package/flab-ui-i18n-it/install',
    '\t$(INSTALL_DIR) $(1)/www/flab/i18n',
    '\t$(INSTALL_DATA) $(PKG_BUILD_DIR)/www/i18n/it-IT.json $(1)/www/flab/i18n/',
    'endef',
    '',
    'define Package/flab-ui/install',
    '\t$(INSTALL_DIR) $(1)/usr/share/flab-ui',
    'endef',
    '',
    '$(eval $(call BuildPackage,flab-ui-base))',
    ...modules.map(m => `$(eval $(call BuildPackage,flab-ui-mod-${m}))`),
    '$(eval $(call BuildPackage,flab-ui-i18n-it))',
    '$(eval $(call BuildPackage,flab-ui))',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'Makefile'), makefile);
}

test('a compliant OpenWrt package directory passes with zero errors or warnings', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'flab-feed-test-'));
  try {
    buildValidPackage(work);
    const res = checkFeed({ packageDir: work, sourceRoot: root, strictTestSync: true });
    assert.deepEqual(res, { errors: [], warnings: [] });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('OpenWrt Makefile and test.sh stoppers are caught (CRLF, PKG_NAME reuse, indentation, PKG_BUILD_DIR ACLs, grep -q, missing catch-all)', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'flab-feed-bad-'));
  try {
    buildValidPackage(work);
    let mk = fs.readFileSync(path.join(work, 'Makefile'), 'utf8');
    mk = mk
      .replace(' +ucode-mod-log', '')
      .replace(' +rpcd-mod-file', '')
      .replace('$(eval $(call BuildPackage,flab-ui))', '$(eval $(call BuildPackage,$(PKG_NAME)))')
      .replace('#!/bin/sh', '  #!/bin/sh')
      .replace('\t$(INSTALL_DIR) $(1)/usr/share/flab-ui', '  $(INSTALL_DIR) $(1)/usr/share/flab-ui\n\t$(INSTALL_DATA) $(PKG_BUILD_DIR)/rpcd/acl.d/flab-base.json $(1)/usr/share/rpcd/acl.d/');
    fs.writeFileSync(path.join(work, 'Makefile'), mk.replace(/\n/g, '\r\n'));

    let sh = fs.readFileSync(path.join(work, 'test.sh'), 'utf8');
    sh = sh.replace("grep 'flab.util 7'", "grep -q 'flab.util 7'").replace(/\*\)\n[\s\S]*?;;\n/, '');
    fs.writeFileSync(path.join(work, 'test.sh'), sh);

    const { errors } = checkFeed({ packageDir: work, sourceRoot: root });
    assert.ok(errors.some(e => e.includes('CRLF')));
    assert.ok(errors.some(e => e.includes('do not reuse $(PKG_NAME)')));
    assert.ok(errors.some(e => e.includes('no leading indentation')));
    assert.ok(errors.some(e => e.includes('indented with a tab')));
    assert.ok(errors.some(e => e.includes('installed from ./files/')));
    assert.ok(errors.some(e => e.includes('grep -q')));
    assert.ok(errors.some(e => e.includes('catch-all')));
    assert.ok(errors.some(e => e.includes('+ucode-mod-log')));
    assert.ok(errors.some(e => e.includes('+rpcd-mod-file')));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('OpenWrt commit formalities and AI_POLICY checks pass valid commits and reject common PR stoppers', () => {
  const good = {
    hash: '0123456789abcdef0123456789abcdef01234567',
    parents: ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
    authorName: 'Marcello Formica',
    authorEmail: 'formicalab@live.it',
    committerName: 'Marcello Formica',
    committerEmail: 'formicalab@live.it',
    subject: 'flab-ui: add new package',
    body: 'Lightweight OpenWrt administration UI.\n\nSigned-off-by: Marcello Formica <formicalab@live.it>\n',
  };
  assert.deepEqual(checkCommitObjects([good]), { errors: [], warnings: [] });
  const unsigned = { ...good, body: 'Lightweight OpenWrt administration UI.\n' };
  assert.equal(checkCommitObjects([unsigned]).errors.length, 1);
  assert.deepEqual(checkCommitObjects([unsigned], { requireSignoff: false }), { errors: [], warnings: [] });

  const bad = checkCommitObjects([{
    ...good,
    parents: ['aaa', 'bbb'],
    committerName: 'github-actions[bot]',
    committerEmail: '41898282+github-actions[bot]@users.noreply.github.com',
    subject: 'flab-ui: Add new package.',
    body: 'Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>\n',
  }]);
  assert.ok(bad.errors.some(e => e.includes('merge commits')));
  assert.ok(bad.errors.some(e => e.includes('bot account')));
  assert.ok(bad.errors.some(e => e.includes('noreply')));
  assert.ok(bad.errors.some(e => e.includes('lowercase word')));
  assert.ok(bad.errors.some(e => e.includes('end with a period')));
  assert.ok(bad.errors.some(e => e.includes('Signed-off-by')));
  assert.ok(bad.errors.some(e => e.includes('tool/AI trailer')));
});

test('GitHub workflows pin every action to a commit SHA, enforce least privilege, and avoid bot noreply/signoff', () => {
  const wfDir = path.join(root, '.github', 'workflows');
  const files = fs.readdirSync(wfDir).filter(f => f.endsWith('.yml') || f.endsWith('.yaml')).sort();
  assert.deepEqual(files, ['ci.yml', 'release.yml']);
  for (const file of files) {
    const src = fs.readFileSync(path.join(wfDir, file), 'utf8').replace(/\r\n/g, '\n');
    assert.match(src, /^permissions:\s*\{\s*\}\s*$/m, `${file} sets top-level permissions: {}`);
    for (const m of src.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)(.*)$/gm)) {
      assert.match(m[1], /^[^@]+@[0-9a-f]{40}$/, `${file}: ${m[1]} must be pinned to a 40-char commit SHA`);
      assert.match(m[2], /#\s*v\d+/, `${file}: ${m[1]} must carry a # vX comment`);
    }
    const checkouts = [...src.matchAll(/uses:\s*actions\/checkout@[0-9a-f]{40}[\s\S]*?(?=\n\s*-\s+(?:name|uses|run):|\n {0,4}[a-z_-]+:|$)/g)];
    assert.ok(checkouts.length >= 1, `${file} has at least one checkout step`);
    for (const block of checkouts) {
      assert.match(block[0], /persist-credentials:\s*false/, `${file}: every actions/checkout step must set persist-credentials: false`);
      const repoMatch = /^\s*repository:\s*(\S+)/m.exec(block[0]);
      if (repoMatch && !repoMatch[1].startsWith('formicalab/')) {
        assert.match(block[0], /^\s*ref:\s*[0-9a-f]{40}\b/m, `${file}: external checkout ${repoMatch[1]} must pin ref to a 40-char commit SHA`);
      }
    }
    assert.doesNotMatch(src, /git config[^\n]*(?:github-actions\[bot\]|@users\.noreply\.github\.com)/, `${file} must not configure git as github-actions[bot] or noreply`);
    assert.doesNotMatch(src, /git commit[^\n]*--signoff/, `${file} must not forge a Signed-off-by from automation`);
  }
  const pkgTest = fs.readFileSync(path.join(root, 'tools/package-test.sh'), 'utf8');
  assert.equal(pkgTest.includes('\r'), false, 'tools/package-test.sh must keep LF line endings');
  const pkgPs1 = fs.readFileSync(path.join(root, 'tools/package.ps1'), 'utf8');
  assert.doesNotMatch(pkgPs1, /\bwsl\b/i, 'tools/package.ps1 must not depend on WSL');
});

test('extractReleaseNotes, stageFeed, prepareFormalityRepo, and buildArtifactChecksums enforce release contracts', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'flab-stage-test-'));
  try {
    const notes = path.join(work, 'CHANGELOG.md');
    fs.writeFileSync(notes, '# Changelog\n\n## 1.2.3 - 2026-12-05\n\n- Added feature X.\n\n## 1.2.2 - 2026-12-01\n\n- Older.\n');
    assert.equal(extractReleaseNotes(notes, '1.2.3'), '- Added feature X.');
    assert.throws(() => extractReleaseNotes(notes, '9.9.9'), /has no '## 9\.9\.9' section/);
    fs.writeFileSync(notes, '# Changelog\n\n## 1.2.4\n\n## 1.2.3\n\n- Body.\n');
    assert.throws(() => extractReleaseNotes(notes, '1.2.4'), /is empty/);

    const pkgDir = path.join(work, 'pkg');
    buildValidPackage(pkgDir);
    fs.writeFileSync(path.join(pkgDir, 'files/usr/share/rpcd/acl.d/flab-stale.json'), '{}\n');
    fs.writeFileSync(path.join(pkgDir, 'test.sh'), '#!/bin/sh\necho outdated\n');
    const newHash = 'b'.repeat(64);
    stageFeed({ packageDir: pkgDir, sourceRoot: root, version: '1.2.3', hash: newHash });
    assert.equal(fs.existsSync(path.join(pkgDir, 'files/usr/share/rpcd/acl.d/flab-stale.json')), false);
    assert.deepEqual(checkFeed({ packageDir: pkgDir, sourceRoot: root, strictTestSync: true }), { errors: [], warnings: [] });

    const formalityRepo = path.join(work, 'formalities');
    const { baseSha, headSha } = prepareFormalityRepo({ packageDir: pkgDir, outDir: formalityRepo });
    assert.match(baseSha, /^[0-9a-f]{40}$/);
    assert.match(headSha, /^[0-9a-f]{40}$/);
    assert.notEqual(baseSha, headSha);

    const sums = buildArtifactChecksums(root).trim().split('\n');
    assert.ok(sums.length > 50);
    assert.ok(sums.some(l => /^[0-9a-f]{64}  \/www\/flab\/index\.html$/.test(l)));
    assert.ok(sums.some(l => /^[0-9a-f]{64}  \/usr\/share\/rpcd\/ucode\/flab\.system\.uc$/.test(l)));
    assert.ok(sums.some(l => /^[0-9a-f]{64}  \/usr\/share\/ucode\/flab\/util\.uc$/.test(l)));
    assert.ok(sums.some(l => /^[0-9a-f]{64}  \/usr\/share\/rpcd\/acl\.d\/flab-base\.json$/.test(l)));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test('allowSubset (--subset) validates a phased PR package subset and rejects unused ACLs, dead test branches, or incomplete module pages', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'flab-subset-test-'));
  try {
    const aclDir = path.join(work, 'files', 'usr', 'share', 'rpcd', 'acl.d');
    fs.mkdirSync(aclDir, { recursive: true });
    const subsetAcls = ['flab-base.json', 'flab-system.json', 'flab-sensors.json', 'flab-settings.json', 'flab-acme.json', 'flab-backup.json', 'flab-certs.json', 'flab-network.json', 'flab-vlan.json'];
    for (const f of subsetAcls) {
      const content = fs.readFileSync(path.join(root, 'rpcd', 'acl.d', f), 'utf8').replace(/\r\n/g, '\n');
      fs.writeFileSync(path.join(aclDir, f), content);
    }
    const subsetMakefile = [
      '#',
      '# Copyright (C) 2026 Marcello Formica',
      '#',
      'include $(TOPDIR)/rules.mk',
      '',
      'PKG_NAME:=flab-ui',
      'PKG_VERSION:=0.2.6',
      'PKG_RELEASE:=1',
      'PKG_SOURCE:=$(PKG_NAME)-$(PKG_VERSION).tar.xz',
      'PKG_SOURCE_URL:=https://github.com/formicalab/flab-ui/releases/download/v$(PKG_VERSION)',
      `PKG_HASH:=${'c'.repeat(64)}`,
      'PKG_MAINTAINER:=Marcello Formica <formicalab@live.it>',
      'PKG_LICENSE:=MIT',
      'PKG_LICENSE_FILES:=LICENSE www/LICENSE',
      '',
      'include $(INCLUDE_DIR)/package.mk',
      '',
      'define Package/flab-ui/Default',
      '  SECTION:=admin',
      '  CATEGORY:=Administration',
      '  PKGARCH:=all',
      'endef',
      '',
      'define Package/flab-ui-base',
      '  $(Package/flab-ui/Default)',
      '  TITLE:=Base shell',
      '  DEPENDS:=+rpcd +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-log +ucode-mod-ubus +ucode-mod-uci +ucode-mod-uloop +uhttpd +uhttpd-mod-ubus',
      'endef',
      '',
      'define Package/flab-ui-mod-network',
      '  $(Package/flab-ui/Default)',
      '  TITLE:=Network module',
      '  DEPENDS:=+flab-ui-base',
      'endef',
      '',
      'define Build/Compile',
      'endef',
      '',
      'define Package/flab-ui-base/install',
      '\t$(CP) $(PKG_BUILD_DIR)/www/js/pages/overview/. $(1)/www/flab/js/pages/overview/',
      '\t$(CP) $(PKG_BUILD_DIR)/www/js/pages/settings/. $(1)/www/flab/js/pages/settings/',
      '\t$(INSTALL_DATA) $(PKG_BUILD_DIR)/www/css/app.css $(1)/www/flab/css/',
      '\t$(INSTALL_DATA) $(PKG_BUILD_DIR)/rpcd/ucode/flab.system.uc $(PKG_BUILD_DIR)/rpcd/ucode/flab.sensors.uc $(PKG_BUILD_DIR)/rpcd/ucode/flab.backup.uc $(PKG_BUILD_DIR)/rpcd/ucode/flab.certs.uc $(1)/usr/share/rpcd/ucode/',
      '\t$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/flab-base.json ./files/usr/share/rpcd/acl.d/flab-system.json ./files/usr/share/rpcd/acl.d/flab-sensors.json ./files/usr/share/rpcd/acl.d/flab-settings.json ./files/usr/share/rpcd/acl.d/flab-acme.json ./files/usr/share/rpcd/acl.d/flab-backup.json ./files/usr/share/rpcd/acl.d/flab-certs.json $(1)/usr/share/rpcd/acl.d/',
      'endef',
      '',
      'define Install/FlabFrontend',
      '\t$(CP) $(foreach d,$(2),$(PKG_BUILD_DIR)/www/js/pages/$(d)) $(1)/www/flab/js/pages/',
      '\t$(INSTALL_DATA) $(PKG_BUILD_DIR)/www/modules/$(3).json $(1)/www/flab/modules/',
      'endef',
      '',
      'define Install/FlabBackend',
      '\t$(INSTALL_DATA) $(foreach p,$(2),$(PKG_BUILD_DIR)/rpcd/ucode/flab.$(p).uc) $(1)/usr/share/rpcd/ucode/',
      '\t$(INSTALL_DATA) $(foreach a,$(3),./files/usr/share/rpcd/acl.d/flab-$(a).json) $(1)/usr/share/rpcd/acl.d/',
      'endef',
      '',
      'define Package/flab-ui-mod-network/install',
      '\t$(call Install/FlabFrontend,$(1),network interfaces connected,network)',
      '\t$(call Install/FlabBackend,$(1),network,network vlan)',
      'endef',
      '',
      '$(eval $(call BuildPackage,flab-ui-base))',
      '$(eval $(call BuildPackage,flab-ui-mod-network))',
      '',
    ].join('\n');
    const subsetTestSh = [
      '#!/bin/sh',
      '# shellcheck shell=busybox',
      'case "$1" in',
      'flab-ui-base)',
      '\t[ -s /www/flab/index.html ] || exit 1',
      '\t;;',
      'flab-ui-mod-network)',
      '\t[ -s /www/flab/modules/network.json ] || exit 1',
      '\t;;',
      '*)',
      '\techo "Untested: $1" >&2',
      '\texit 1',
      '\t;;',
      'esac',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(work, 'Makefile'), subsetMakefile);
    fs.writeFileSync(path.join(work, 'test.sh'), subsetTestSh);

    // Without allowSubset, missing modules and metapackage are rejected.
    const fullRes = checkFeed({ packageDir: work, sourceRoot: root, allowSubset: false });
    assert.ok(fullRes.errors.some(e => e.includes('metapackage')));
    assert.ok(fullRes.errors.some(e => e.includes("module package definition 'asterisk'")));

    // With allowSubset, the 2-package subset passes cleanly.
    const subRes = checkFeed({ packageDir: work, sourceRoot: root, allowSubset: true });
    assert.deepEqual(subRes, { errors: [], warnings: [] });

    // Unused ACL file in ./files/, missing page dir from network.json, or dead test.sh case branch are caught.
    fs.writeFileSync(path.join(aclDir, 'flab-asterisk.json'), '{}\n');
    fs.writeFileSync(path.join(work, 'Makefile'), subsetMakefile.replace('network interfaces connected', 'network interfaces'));
    fs.writeFileSync(path.join(work, 'test.sh'), subsetTestSh.replace('flab-ui-mod-network)', 'flab-ui-mod-network|flab-ui-mod-asterisk)'));
    const broken = checkFeed({ packageDir: work, sourceRoot: root, allowSubset: true });
    assert.ok(broken.errors.some(e => e.includes('flab-asterisk.json')));
    assert.ok(broken.errors.some(e => e.includes("imports '../connected/', which is not installed")));
    assert.ok(broken.errors.some(e => e.includes("case branch 'flab-ui-mod-asterisk' is not built")));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

