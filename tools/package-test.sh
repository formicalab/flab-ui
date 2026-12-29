#!/bin/sh
# Smoke test of each built flab-ui package, run by the hosted release in an OpenWrt rootfs container and by openwrt/packages CI (as
# admin/flab-ui/test.sh, copied by tools/check-openwrt-feed.mjs --stage). $1 is the installed package: its files must be present, its
# rpcd plugins must compile and have an ACL file.

# shellcheck shell=busybox

# Compiles a ucode plugin to catch syntax errors.
compile() {
	ucode -c -o /dev/null "$1" || exit 1
	echo "compiled $1"
}

# Every plugin flab.<name>.uc needs its ACL file flab-<name>.json.
acl_pair() {
	acl="/usr/share/rpcd/acl.d/$(basename "$1" .uc | tr . -).json"
	[ -s "$acl" ] || { echo "missing $acl for $1" >&2; exit 1; }
}

# Prints the values of the list $2 of the module manifest $1: "pages" (the folders of its entries and its extra ones),
# "plugins" or "acl". Fails when the manifest cannot be read.
listed() {
	FILE="$1" KEY="$2" ucode -e '
		import { readfile } from "fs";
		let m = json(readfile(getenv("FILE"))), key = getenv("KEY");
		let list = key == "pages" ? [ ...map(m.entries, (e) => split(e.module, "/")[1]), ...(m.package.dirs ?? []) ] : (m.package[key] ?? []);
		for (let x in uniq(list))
			print(x, "\n");'
}

case "$1" in
flab-ui-base)
	for f in /www/flab/index.html /www/flab/css/app.css /www/flab/js/main.js \
		/www/flab/js/core/ubus.js /www/flab/LICENSE \
		/usr/share/rpcd/acl.d/flab-base.json \
		/usr/share/rpcd/acl.d/flab-settings.json \
		/usr/share/rpcd/acl.d/flab-acme.json; do
		[ -s "$f" ] || { echo "missing $f" >&2; exit 1; }
	done
	for lib in util exec redact vici jobs worker diag-jobs diag-validation; do
		[ -s "/usr/share/ucode/flab/$lib.uc" ] || { echo "missing $lib.uc" >&2; exit 1; }
		ucode -e "import * as m from 'flab.$lib'; exit(type(m) == 'object' ? 0 : 1);" || exit 1
	done
	for plugin in system sensors backup certs; do
		compile "/usr/share/rpcd/ucode/flab.$plugin.uc"
		acl_pair "/usr/share/rpcd/ucode/flab.$plugin.uc"
	done
	;;
flab-ui-mod-*)
	# A module's manifest names what its package installs: its pages, its rpcd plugins and any ACL files besides the plugins'.
	module="/www/flab/modules/${1#flab-ui-mod-}.json"
	[ -s "$module" ] || { echo "missing $module" >&2; exit 1; }
	pages=$(listed "$module" pages) && plugins=$(listed "$module" plugins) && acls=$(listed "$module" acl) || exit 1
	for page in $pages; do
		[ -n "$(ls "/www/flab/js/pages/$page" 2>/dev/null)" ] || { echo "missing page folder $page" >&2; exit 1; }
	done
	for plugin in $plugins; do
		compile "/usr/share/rpcd/ucode/flab.$plugin.uc"
		acl_pair "/usr/share/rpcd/ucode/flab.$plugin.uc"
	done
	for acl in $acls; do
		[ -s "/usr/share/rpcd/acl.d/flab-$acl.json" ] || { echo "missing flab-$acl.json" >&2; exit 1; }
	done
	;;
flab-ui-i18n-*)
	language="${1#flab-ui-i18n-}"
	for catalog in /www/flab/i18n/"$language"-*.json; do
		[ -s "$catalog" ] || { echo "missing $catalog" >&2; exit 1; }
		FILE="$catalog" ucode -e 'import { readfile } from "fs"; let d = json(readfile(getenv("FILE"))); exit(type(d) == "object" && type(d._meta?.label) == "string" ? 0 : 1);' || exit 1
	done
	;;
flab-ui)
	# The metapackage's dependencies provide every module.
	ucode -e 'import { num } from "flab.util"; print("flab.util ", num("7"), "\n");' |
		grep 'flab.util 7'
	;;
*)
	echo "Untested package: $1" >&2
	exit 1
	;;
esac
