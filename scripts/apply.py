#!/usr/bin/env python3
"""Turn a clean RustDesk checkout into Altair.

    python3 scripts/apply.py --src <rustdesk checkout> [--allow-missing-key]

Every edit states how many times its text must occur. If upstream changes one of
those places the script stops and names it, so a build can never ship half-branded
or keep pointing at someone else's servers.
"""
import argparse, base64, json, re, shutil, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
B = json.loads((ROOT / "brand.json").read_text())
APP, SLUG = B["app_name"], B["app_name"].lower()
SITE, DOMAIN = B["website"], B["domain"]
OLD_KEY = "OeVuKk5nlHiXp+APNn0Y3pC1Iwpwn44JGqrQCsWqmBw="
COPY_OLD = "Copyright © 2026 Purslane Tech Pte. Ltd. All rights reserved."
# The original copyright notice stays: the AGPL requires it.
COPY_NEW = f"Copyright © {B['year']} {B['company']}. Based on RustDesk, copyright © Purslane Tech Pte. Ltd. AGPL-3.0."

HBB = "libs/hbb_common/src/"
FL = "flutter/lib/"
AND = "flutter/android/app/"
MAC = "flutter/macos/"
KT = AND + "src/main/kotlin/com/carriez/flutter_hbb/"

# (file, old text, new text, exact number of occurrences)
EDITS = [
    # --- identity and servers
    (HBB + "config.rs", 'RwLock::new("RustDesk".to_owned())', f'RwLock::new("{APP}".to_owned())', 1),
    (HBB + "config.rs", '&["rs-ny.rustdesk.com"]', f'&["{B["rendezvous_server"]}"]', 1),
    (HBB + "config.rs", OLD_KEY, "@KEY@", 1),
    (HBB + "lib.rs", "https://api.rustdesk.com/version/latest", f"https://api.{DOMAIN}/version/latest", 1),
    ("src/common.rs", '    "https://admin.rustdesk.com".to_owned()', f'    "https://admin.{DOMAIN}".to_owned()', 1),
    ("src/common.rs", 'host == "rustdesk.com" || host.ends_with(".rustdesk.com")',
     f'host == "{DOMAIN}" || host.ends_with(".{DOMAIN}")', 1),
    # The account is for our own server only. The relay neither needs its token nor has the key exchange
    # that RustDesk insists on before sending one, so a signed-in app could not connect to anything.
    ("src/ui_session_interface.rs", '    let token = LocalConfig::get_option("access_token");', "    let token = String::new();", 1),
    ("src/auth_2fa.rs", 'const ISSUER: &str = "RustDesk";', f'const ISSUER: &str = "{APP}";', 1),
    ("src/server/uinput.rs", '"RustDesk UInput Keyboard"', f'"{APP} UInput Keyboard"', 1),
    ("src/whiteboard/windows.rs", '"RustDesk whiteboard"', f'"{APP} whiteboard"', 1),
    ("src/whiteboard/linux.rs", '"RustDesk whiteboard"', f'"{APP} whiteboard"', 1),
    # --- links and names in the interface
    (FL + "desktop/pages/connection_page.dart", "https://rustdesk.com/pricing", SITE, 1),
    (FL + "desktop/pages/desktop_home_page.dart", "https://rustdesk.com/download", SITE, 1),
    (FL + "desktop/pages/desktop_setting_page.dart", "https://rustdesk.com/privacy.html", B["privacy_url"], 1),
    (FL + "desktop/pages/desktop_setting_page.dart", "'https://rustdesk.com'", f"'{SITE}'", 1),
    (FL + "desktop/pages/desktop_setting_page.dart",
     "'Copyright © ${DateTime.now().toString().substring(0, 4)} Purslane Tech Pte. Ltd.\\n$license'",
     f"'Copyright © {B['year']} {B['company']}\\nBased on RustDesk © Purslane Tech Pte. Ltd. (AGPL-3.0)\\n$license'", 1),
    (FL + "desktop/pages/install_page.dart", "https://rustdesk.com/privacy.html", B["privacy_url"], 2),
    (FL + "desktop/widgets/tabbar_widget.dart", '"RustDesk",', f'"{APP}",', 1),
    (FL + "mobile/pages/connection_page.dart", "https://rustdesk.com/download", SITE, 1),
    (FL + "mobile/pages/settings_page.dart", "https://rustdesk.com/privacy.html", B["privacy_url"], 1),
    (FL + "mobile/pages/settings_page.dart", "'https://rustdesk.com/'", f"'{SITE}/'", 2),
    (FL + "mobile/pages/settings_page.dart", "Text('rustdesk.com'", f"Text('{DOMAIN}'", 2),
    # The first screen carries only our name; the credit to RustDesk stays on the About pages.
    (FL + "common.dart", """bind.mainGetBuildinOption(key: "hide-powered-by-me") == 'Y'""",
     """bind.mainGetBuildinOption(key: "hide-powered-by-me") != 'N'""", 1),
    # Accounts are Google only, so the sign-in window shows no user name and password fields.
    (FL + "common/widgets/login.dart", "bind.mainGetBuildinOption(key: kOptionHideAccountPasswordLogin) == 'Y';",
     "bind.mainGetBuildinOption(key: kOptionHideAccountPasswordLogin) != 'N';", 1),
    # The default server is ours, so do not advise people to set up their own.
    (FL + "desktop/pages/connection_page.dart", "_svcIsUsingPublicServer.value = await bind.mainIsUsingPublicServer();",
     "_svcIsUsingPublicServer.value = false;", 1),
    (FL + "mobile/pages/settings_page.dart", """            SettingsTile(
                title: Text(translate("Build Date")),""", """            SettingsTile(
                title: Text('Based on RustDesk'),
                value: Padding(
                  padding: EdgeInsets.symmetric(vertical: 8),
                  child: Text('© Purslane Tech Pte. Ltd. (AGPL-3.0)'),
                ),
                leading: Icon(Icons.info_outline)),
            SettingsTile(
                title: Text(translate("Build Date")),""", 1),
    # Posters for free use, over everything else in the session windows (overlay/.../altair_ads.dart).
    (FL + "main.dart", """        child = _keepScaleBuilder(context, child);
        child = botToastBuilder(context, child);
        return child;""", """        child = _keepScaleBuilder(context, child);
        child = botToastBuilder(context, child);
        return altairAds(child);""", 1),
    (FL + "main.dart", "import 'package:flutter_hbb/common/widgets/overlay.dart';",
     "import 'package:flutter_hbb/common/widgets/altair_ads.dart';\nimport 'package:flutter_hbb/common/widgets/overlay.dart';", 1),
    # --- Windows executable details
    ("Cargo.toml", f'LegalCopyright = "{COPY_OLD}"', f'LegalCopyright = "{COPY_NEW}"', 1),
    ("Cargo.toml", 'ProductName = "RustDesk"', f'ProductName = "{APP}"', 1),
    ("Cargo.toml", 'FileDescription = "RustDesk Remote Desktop"', f'FileDescription = "{B["description"]}"', 1),
    ("Cargo.toml", 'OriginalFilename = "rustdesk.exe"', f'OriginalFilename = "{APP}.exe"', 1),
    ("libs/portable/Cargo.toml", f'LegalCopyright = "{COPY_OLD}"', f'LegalCopyright = "{COPY_NEW}"', 1),
    ("libs/portable/Cargo.toml", 'ProductName = "RustDesk"', f'ProductName = "{APP}"', 1),
    ("libs/portable/Cargo.toml", 'FileDescription = "RustDesk Remote Desktop"', f'FileDescription = "{B["description"]}"', 1),
    ("libs/portable/Cargo.toml", 'OriginalFilename = "rustdesk.exe"', f'OriginalFilename = "{APP}.exe"', 1),
    ("flutter/windows/runner/Runner.rc", '"CompanyName", "Purslane Tech Pte. Ltd."', f'"CompanyName", "{B["company"]}"', 1),
    ("flutter/windows/runner/Runner.rc", '"RustDesk Remote Desktop"', f'"{B["description"]}"', 1),
    ("flutter/windows/runner/Runner.rc", '"InternalName", "rustdesk"', f'"InternalName", "{SLUG}"', 1),
    ("flutter/windows/runner/Runner.rc", COPY_OLD, COPY_NEW, 1),
    ("flutter/windows/runner/Runner.rc", '"OriginalFilename", "rustdesk.exe"', f'"OriginalFilename", "{APP}.exe"', 1),
    ("flutter/windows/runner/Runner.rc", '"ProductName", "RustDesk"', f'"ProductName", "{APP}"', 1),
    ("flutter/windows/runner/main.cpp", 'L"RustDesk"', f'L"{APP}"', 1),
    # --- Linux. The program, its service and its files are called altair, so it can sit next to RustDesk.
    ("flutter/linux/CMakeLists.txt", 'set(BINARY_NAME "rustdesk")', f'set(BINARY_NAME "{SLUG}")', 1),
    ("flutter/linux/CMakeLists.txt", 'set(APPLICATION_ID "com.carriez.flutter_hbb")', f'set(APPLICATION_ID "{B["desktop_id"]}")', 1),
    ("flutter/linux/my_application.cc", 'load_icon(theme, "rustdesk"', f'load_icon(theme, "{SLUG}"', 1),
    ("flutter/linux/my_application.cc", 'set_title(header_bar, "rustdesk")', f'set_title(header_bar, "{APP}")', 1),
    ("flutter/linux/my_application.cc", 'set_title(window, "rustdesk")', f'set_title(window, "{APP}")', 1),
    ("src/server/dbus.rs", '"org.rustdesk.rustdesk"', f'"{B["desktop_id"]}"', 1),
    ("libs/scrap/src/common/drmtap_dl.rs", '"/usr/lib/rustdesk/libdrmtap.so.0"', f'"/usr/lib/{SLUG}/libdrmtap.so.0"', 1),
    ("build.py", "tmpdeb/usr/lib/rustdesk", f"tmpdeb/usr/lib/{SLUG}", 3),
    ("build.py", "b'/usr/lib/rustdesk/libdrmtap.so.0'", f"b'/usr/lib/{SLUG}/libdrmtap.so.0'", 1),
    # --- macOS. Labels of the background service follow from the app name at run time (macos.rs).
    (MAC + "Runner/Configs/AppInfo.xcconfig", "PRODUCT_NAME = RustDesk", f"PRODUCT_NAME = {APP}", 1),
    (MAC + "Runner/Configs/AppInfo.xcconfig", "PRODUCT_BUNDLE_IDENTIFIER = com.carriez.flutterHbb", f"PRODUCT_BUNDLE_IDENTIFIER = {B['desktop_id']}", 1),
    (MAC + "Runner/Configs/AppInfo.xcconfig", COPY_OLD, COPY_NEW, 1),
    (MAC + "Runner/Info.plist", "<string>com.carriez.rustdesk</string>", f"<string>{B['desktop_id']}</string>", 1),
    (MAC + "Runner/Info.plist", "<string>rustdesk</string>", f"<string>{SLUG}</string>", 1),
    (MAC + "Runner/Base.lproj/MainMenu.xib", 'customModule="RustDesk"', f'customModule="{APP}"', 2),
    (MAC + "Runner.xcodeproj/xcshareddata/xcschemes/Runner.xcscheme", '"RustDesk.app"', f'"{APP}.app"', 4),
    (MAC + "Runner.xcodeproj/project.pbxproj", "RustDesk.app", f"{APP}.app", 4),
    (MAC + "Runner.xcodeproj/project.pbxproj", "PRODUCT_BUNDLE_IDENTIFIER = com.carriez.rustdesk;", f"PRODUCT_BUNDLE_IDENTIFIER = {B['desktop_id']};", 3),
    ("build.py", "Release/RustDesk.app/Contents/MacOS/'", f"Release/{APP}.app/Contents/MacOS/'", 1),
    # --- Android. The Kotlin package and the JNI library keep their names: native code binds to them.
    (AND + "build.gradle", 'applicationId "com.carriez.flutter_hbb"', f'applicationId "{B["android_application_id"]}"', 1),
    (AND + "src/main/AndroidManifest.xml", 'android:label="RustDesk"', f'android:label="{APP}"', 1),
    (AND + "src/main/AndroidManifest.xml", 'android:label="RustDesk Input"', f'android:label="{APP} Input"', 1),
    (AND + "src/main/AndroidManifest.xml", 'android:scheme="rustdesk"', f'android:scheme="{SLUG}"', 1),
    (AND + "src/main/res/values/strings.xml", "RustDesk", APP, 3),
    (AND + "src/main/res/values/ic_launcher_background.xml", "#ffffff", "#0A0F1F", 1),
    (KT + "BootReceiver.kt", '"RustDesk is Open"', f'"{APP} is Open"', 1),
    (KT + "MainService.kt", 'DEFAULT_NOTIFY_TITLE = "RustDesk"', f'DEFAULT_NOTIFY_TITLE = "{APP}"', 1),
    (KT + "MainService.kt", 'channelId = "RustDesk"', f'channelId = "{APP}"', 1),
    (KT + "MainService.kt", '"RustDesk Service"', f'"{APP} Service"', 1),
    (KT + "MainService.kt", '"RustDesk Service Channel"', f'"{APP} Service Channel"', 1),
]

# The installer option says what it does. Languages without an entry show the English text.
PRINT_LABEL = "Enable remote printing (optional)"
PRINT_ANCHOR = '        ("Install {} Printer", '
EDITS.append((FL + "desktop/pages/install_page.dart", "label: 'Install {$appName} Printer'", f"label: '{PRINT_LABEL}'", 1))
for lang, text in json.loads((ROOT / "scripts/printing_label.json").read_text(encoding="utf-8")).items():
    EDITS.append((f"src/lang/{lang}.rs", PRINT_ANCHOR, f'        ("{PRINT_LABEL}", "{text}"),\n{PRINT_ANCHOR}', 1))

# Linux packaging: here every "rustdesk" is a name of ours. The files get our name too.
RENAME = ["res/rustdesk.service", "res/rustdesk.desktop", "res/rustdesk-link.desktop"]
PACKAGING = RENAME + ["res/DEBIAN/postinst", "res/DEBIAN/postrm", "res/DEBIAN/preinst", "res/DEBIAN/prerm",
                      "res/rpm-flutter.spec", "res/rpm-flutter-suse.spec"]


def ours(t):
    for old, new in (("info@rustdesk.com", B["support_email"]), ("https://rustdesk.com", SITE), ("GPL-3.0", "AGPL-3.0"),
                     ("The best open-source remote desktop client software, written in Rust.", f"{B['description']}, based on RUSTDESK."),
                     ("A remote control software.", f"{B['description']}, based on RUSTDESK."),
                     ("Maintainer: rustdesk", f"Maintainer: {B['company']}"), ("Vendor:     rustdesk", f"Vendor:     {B['company']}"),
                     ("librustdesk", "LIBRARY"),       # the library inside the program keeps its name
                     ("rustdesk", SLUG), ("RustDesk", APP), ("RUSTDESK", "RustDesk"), ("LIBRARY", "librustdesk")):
        t = t.replace(old, new)
    return t


# After the edits, none of these may remain outside comments and tests.
FORBIDDEN = [r"rs-[a-z]+\.rustdesk\.com", r"(api|admin)\.rustdesk\.com", re.escape(OLD_KEY)]
SCAN = [("src", "*.rs"), ("libs/hbb_common/src", "*.rs"), ("libs/base/src", "*.rs"), ("flutter/lib", "*.dart")]


def check_key(key, allow_missing):
    if not key:
        if allow_missing:
            print("WARNING: public_key is empty; this build cannot connect to a server that enforces a key")
            return
        sys.exit("brand.json: public_key is empty. Set up the relay first (deploy/relay) and paste its public key.")
    try:
        ok = len(base64.b64decode(key, validate=True)) == 32
    except ValueError:
        ok = False
    if not ok:
        sys.exit("brand.json: public_key is not a 32-byte base64 key (use id_ed25519.pub, never id_ed25519)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, type=Path)
    ap.add_argument("--allow-missing-key", action="store_true")
    a = ap.parse_args()
    check_key(B["public_key"], a.allow_missing_key)

    # Check everything first and write only if all of it matches.
    texts, problems, crlf = {}, [], set()
    for f, old, new, n in EDITS:
        p = a.src / f
        if f not in texts:
            if not p.exists():
                problems.append(f"{f}: file is gone")
                texts[f] = None
                continue
            # A Windows checkout has CRLF line ends; match on LF and restore them when writing.
            texts[f] = p.read_bytes().decode("utf-8")
            if "\r\n" in texts[f]:
                crlf.add(f)
                texts[f] = texts[f].replace("\r\n", "\n")
        if texts[f] is None:
            continue
        found = texts[f].count(old)
        if found != n:
            problems.append(f"{f}: expected {n}x, found {found}x: {old[:80]}")
            continue
        texts[f] = texts[f].replace(old, new.replace("@KEY@", B["public_key"]))
    for f in PACKAGING:
        t = (a.src / f).read_text(encoding="utf-8") if (a.src / f).exists() else ""
        if "rustdesk" not in t:
            problems.append(f"{f}: no longer names rustdesk")
        texts[f] = ours(t)
    # In build.py only the parts that write and check the .deb.
    for start, end in (("def generate_control_file(", "def ffi_bindgen_function_refactor("), ("def build_flutter_deb(", "def build_deb_from_folder(")):
        t = texts["build.py"] or ""
        if t.count(start) != 1 or t.count(end) != 1 or t.index(start) > t.index(end):
            problems.append(f"build.py: cannot find {start}")
            continue
        i, j = t.index(start), t.index(end)
        texts["build.py"] = t[:i] + ours(t[i:j]) + t[j:]
    overlay = [p for p in (ROOT / "overlay").rglob("*") if p.is_file()]
    for p in overlay:
        rel = p.relative_to(ROOT / "overlay")
        if not (a.src / rel).exists() and rel.name not in NEW_FILES:
            problems.append(f"{rel}: path no longer exists upstream")
    if problems:
        sys.exit("Rebrand does not match this upstream version:\n  - " + "\n  - ".join(problems))

    for f, t in texts.items():
        (a.src / f).write_bytes((t.replace("\n", "\r\n") if f in crlf else t).encode("utf-8"))
    for f in RENAME:
        (a.src / f).rename(a.src / f.replace("rustdesk", SLUG))
    for p in overlay:
        dst = a.src / p.relative_to(ROOT / "overlay")
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(p, dst)

    left = []
    for d, g in SCAN:
        for p in (a.src / d).rglob(g):
            if "test" in p.name or "generated" in p.name:
                continue
            for i, line in enumerate(p.read_text(encoding="utf-8").split("#[cfg(test)]")[0].splitlines(), 1):
                if line.strip().startswith("//"):
                    continue
                if any(re.search(r, line) for r in FORBIDDEN):
                    left.append(f"{p.relative_to(a.src)}:{i}: {line.strip()[:110]}")
    if left:
        sys.exit("Upstream servers are still referenced:\n  - " + "\n  - ".join(left))
    print(f"OK: {len(EDITS)} edits in {len(texts)} files, {len(overlay)} added or replaced files -> {APP}")


NEW_FILES = {"logo.png", "logo_light.png", "logo_dark.png", "altair_ads.dart"}
if __name__ == "__main__":
    main()
