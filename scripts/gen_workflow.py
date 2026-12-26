#!/usr/bin/env python3
"""Derive .github/workflows/build.yml from the build steps RustDesk itself uses.

    python3 scripts/gen_workflow.py --src <clean rustdesk checkout> [--check]

Toolchain versions, checksums and caches follow upstream, so nothing is maintained
twice. GitHub reads workflows only from this repository, hence the generated copy.
"""
import argparse, copy, json, sys
from pathlib import Path
import yaml

ROOT = Path(__file__).resolve().parent.parent
B = json.loads((ROOT / "brand.json").read_text())
U = json.loads((ROOT / "upstream.json").read_text())["rustdesk"]
APP = B["app_name"]
SLUG = APP.lower()


class Dumper(yaml.SafeDumper):
    def ignore_aliases(self, data):
        return True


Dumper.add_representer(str, lambda d, s: d.represent_scalar("tag:yaml.org,2002:str", s, style="|" if "\n" in s else None))


def sub(text, old, new, n=1):
    if text.count(old) != n:
        sys.exit(f"upstream build steps changed, expected {n}x: {old}")
    return text.replace(old, new)


def step(job, name):
    m = [s for s in job["steps"] if s.get("name") == name]
    if len(m) != 1:
        sys.exit(f"upstream step not found exactly once: {name}")
    return m[0]


def adapt(job, checkout_uses, drop):
    out, dropped = [], set()
    for s in copy.deepcopy(job["steps"]):
        name = s.get("name", "")
        if name in drop:
            dropped.add(name)
            continue
        if name == "Checkout source code":
            s["with"] = {"persist-credentials": False, "submodules": "recursive", "repository": U["repository"], "ref": U["commit"]}
            out += [
                s,
                {"name": f"Checkout {APP} branding", "uses": checkout_uses, "with": {"persist-credentials": False, "path": ".altair"}},
                {"name": f"Turn RustDesk into {APP}", "shell": "bash", "env": {"ALLOW": "${{ inputs.allow-missing-key && '--allow-missing-key' || '' }}"},
                 "run": 'PY=$(command -v python3 || command -v python)\n"$PY" -X utf8 .altair/scripts/apply.py --src . $ALLOW\n'},
            ]
            continue
        c = s.get("if")
        if c:
            c = c.replace("refs/heads/master", "refs/heads/main").replace("!inputs.upload-artifact", "inputs.upload-artifact")
            for x in ("inputs.upload-artifact", "inputs.use-cache"):
                c = c.replace(x + " && ", "").replace(x, "true")
            if c.replace(" ", "") in ("${{true}}", "true"):
                del s["if"]
            else:
                s["if"] = c
        w = s.get("with") or {}
        for k, v in w.items():
            if k == "doNotCache":
                w[k] = False          # upstream skips caches when publishing; here they save paid minutes
            elif k == "cache" and "inputs." in str(v):
                w[k] = True
            elif isinstance(v, str):
                w[k] = v.replace("refs/heads/master", "refs/heads/main")
        out.append(s)
    if set(drop) - dropped:
        sys.exit(f"upstream no longer has these steps: {sorted(set(drop) - dropped)}")
    job = {k: copy.deepcopy(v) for k, v in job.items() if k != "steps"}
    job["steps"] = out
    return job


def build(src):
    wf = yaml.safe_load((src / ".github/workflows/flutter-build.yml").read_text())
    br = yaml.safe_load((src / ".github/workflows/bridge.yml").read_text())
    top = yaml.safe_load((src / ".github/workflows/third-party-RustDeskTempTopMostWindow.yml").read_text())
    jobs = wf["jobs"]
    co = step(jobs["build-for-windows-flutter"], "Checkout source code")["uses"]
    up = next(s["uses"] for s in jobs["build-for-windows-flutter"]["steps"] if s.get("name") == "Upload unsigned")
    ver = wf["env"]["VERSION"]
    if ver != U["tag"]:
        sys.exit(f"upstream.json says {U['tag']} but the checkout is {ver}")

    bridge = adapt(br["jobs"]["generate_bridge"], co, [])
    m = bridge["strategy"]["matrix"]["job"]
    bridge["strategy"]["matrix"]["job"] = [x for x in m if x["artifact-name"] in ("bridge-artifact", "bridge-artifact-flutter-3.44")]

    t = copy.deepcopy(top["jobs"]["build-RustDeskTempTopMostWindow"])
    t.pop("strategy", None)
    d = json.dumps(t)
    for k, v in (("target", "windows-2022"), ("configuration", "Release"), ("platform", "x64"), ("target_version", "Windows10"), ("upload-artifact", "true")):
        d = d.replace("${{ inputs.%s }}" % k, v)
    d = d.replace("${{ env.project_path }}", top["env"]["project_path"])
    topjob = json.loads(d)
    for s in topjob["steps"]:
        if s.get("if") == "true":
            del s["if"]
    topjob["if"] = "inputs.windows"

    win = adapt(jobs["build-for-windows-flutter"], co, [
        "Run the Rust tests", "Upload unsigned", "Sign rustdesk files", "Verify Windows Flutter version",
        "Verify template payload signatures", "Build template packer", "Upload unsigned template packer",
        "Add MSBuild to PATH", "Build msi", "Build pre-built MSI template", "Upload unsigned msi template",
        "Sign rustdesk self-extracted file", "Upload signed Windows Flutter EXE", "Upload signed Windows Flutter MSI", "Publish Release"])
    win["needs"], win["if"] = ["topmost-window", "bridge"], "inputs.windows"
    # The Flutter action calls `unzip -q -o <zip> -d <dir>`; current windows-2022 images may not have it.
    i = next(i for i, s in enumerate(win["steps"]) if s.get("name") == "Install flutter")
    win["steps"].insert(i, {"name": "Provide unzip", "shell": "bash", "run":
        "if command -v unzip; then exit 0; fi\n"
        "command -v 7z\n"
        'mkdir -p "$RUNNER_TEMP/shim"\n'
        "cat > \"$RUNNER_TEMP/shim/unzip\" <<'SH'\n"
        "#!/usr/bin/env bash\n"
        "set -e\n"
        'zip=""; dir="."\n'
        "while [ $# -gt 0 ]; do\n"
        '  case "$1" in -d) dir="$2"; shift ;; -*) ;; *) zip="$1" ;; esac\n'
        "  shift\n"
        "done\n"
        'exec 7z x -y -bso0 -bsp0 "-o$dir" "$zip"\n'
        "SH\n"
        'chmod +x "$RUNNER_TEMP/shim/unzip"\n'
        'cygpath -w "$RUNNER_TEMP/shim" >> "$GITHUB_PATH"\n'})
    win["strategy"]["matrix"]["job"] = [x for x in win["strategy"]["matrix"]["job"] if x["arch"] == "x86_64"]
    s = step(win, "Build self-extracted executable")
    # The unpack folder and the installed program take their name from this file.
    r = sub(s["run"], "pushd ./libs/portable\n", f"mv ./rustdesk/rustdesk.exe ./rustdesk/{APP}.exe\npushd ./libs/portable\n")
    r = sub(r, "-e ../../rustdesk/rustdesk.exe", f"-e ../../rustdesk/{APP}.exe")
    s["run"] = sub(r, "./SignOutput/rustdesk-${{", f"./SignOutput/{APP}-${{{{")
    win["steps"].append({"name": "Upload", "uses": up, "with": {"name": f"{APP}-windows-x86_64", "path": f"./SignOutput/{APP}-*.exe", "if-no-files-found": "error"}})

    an = adapt(jobs["build-rustdesk-android"], co, ["Upload Rustdesk library to Artifacts", "Upload Artifacts", "Publish signed apk package", "Publish unsigned apk package"])
    an["needs"], an["if"] = ["bridge"], "inputs.android"
    an["name"] = "android ${{ matrix.job.arch }}"
    an["strategy"]["matrix"]["job"] = [x for x in an["strategy"]["matrix"]["job"] if x["arch"] in ("aarch64", "armv7")]
    an["steps"] += [
        {"name": "Name the APK", "shell": "bash", "run":
            "mkdir -p out\n"
            'f="${{ steps.sign-rustdesk.outputs.signedReleaseFile }}"; tag=""\n'
            '# Without a release key the APK carries a throwaway debug key: fine for testing, not for release.\n'
            '[ -n "$f" ] || { f=$(ls signed-apk/rustdesk-*.apk | head -1); tag="-test"; }\n'
            f'cp "$f" "out/{APP}-${{{{ env.VERSION }}}}-${{{{ matrix.job.arch }}}}$tag.apk"\n'},
        {"name": "Upload", "uses": up, "with": {"name": f"{APP}-android-${{{{ matrix.job.arch }}}}", "path": "out/*.apk", "if-no-files-found": "error"}}]

    # Google Play wants one bundle that holds both architectures, signed with the upload key.
    an["if"] = "inputs.android || inputs.play"
    an["steps"].append({"name": "Keep the native libraries for the Play bundle", "if": "inputs.play", "uses": up, "with": {
        "name": "natives-${{ matrix.job.arch }}", "path": "flutter/android/app/src/main/jniLibs", "retention-days": 3, "if-no-files-found": "error"}})
    skip = {"Setup vcpkg with Github Actions binary cache", "Restore vcpkg binary cache", "Install vcpkg dependencies", "Save vcpkg binary cache",
            "Build rustdesk lib", "Build rustdesk", "Setup sign tool version variable", "Sign app APK", "Name the APK", "Upload",
            "Keep the native libraries for the Play bundle"}
    have = {s.get("name") for s in an["steps"]}
    if skip - have:
        sys.exit(f"upstream Android steps changed: {sorted(skip - have)}")
    dl = next(s["uses"] for s in an["steps"] if s.get("name") == "Restore bridge files")
    play = {"name": "Google Play bundle", "needs": ["bridge", "android"], "if": "inputs.play", "runs-on": "ubuntu-24.04",
            "steps": [{"name": "Unpack the upload key", "shell": "bash", "env": {"KEY": "${{ secrets.ALTAIR_UPLOAD_KEY }}"}, "run":
                       'if [ -z "$KEY" ]; then echo "::error::Add the repository secret ALTAIR_UPLOAD_KEY first"; exit 1; fi\n'
                       'umask 077; mkdir -p "$RUNNER_TEMP/key"\n'
                       'printf %s "$KEY" | tr -d "[:space:]" | base64 -d | tar -xz -C "$RUNNER_TEMP/key"\n'
                       'test -s "$RUNNER_TEMP/key/upload.p12"; test -s "$RUNNER_TEMP/key/key.properties"\n'}]
            + [copy.deepcopy(s) for s in an["steps"] if s.get("name") not in skip]
            + [{"name": "Restore the native libraries", "uses": dl, "with": {"pattern": "natives-*", "merge-multiple": True, "path": "flutter/android/app/src/main/jniLibs"}},
               {"name": "Build the bundle", "shell": "bash", "env": {"JAVA_HOME": "/usr/lib/jvm/java-17-openjdk-amd64"}, "run":
                "set -euo pipefail\n"
                "export PATH=$JAVA_HOME/bin:$PATH\n"
                "find flutter/android/app/src/main/jniLibs -type f | sort\n"
                'sed -i "s/org.gradle.jvmargs=-Xmx1024M/org.gradle.jvmargs=-Xmx4g/g" flutter/android/gradle.properties\n'
                'cp "$RUNNER_TEMP/key/key.properties" flutter/android/key.properties\n'
                'echo "storeFile=$RUNNER_TEMP/key/upload.p12" >> flutter/android/key.properties\n'
                "pushd flutter\n"
                "# Play refuses a version code it has seen before; the run number only goes up.\n"
                "flutter build appbundle --release --target-platform android-arm,android-arm64 --build-number $((1000 + GITHUB_RUN_NUMBER))\n"
                "popd\n"
                f"mkdir -p out && cp flutter/build/app/outputs/bundle/release/app-release.aab out/{APP}-${{{{ env.VERSION }}}}-$((1000 + GITHUB_RUN_NUMBER)).aab\n"},
               {"name": "Check the bundle", "shell": "bash", "run":
                "set -euo pipefail\n"
                "f=$(ls out/*.aab)\n"
                'jarsigner -verify "$f" | grep -q "jar verified"\n'
                'keytool -printcert -jarfile "$f" | grep -E "Owner|SHA256:"\n'
                'mkdir x && unzip -q "$f" "base/lib/*" -d x\n'
                "test -s x/base/lib/arm64-v8a/librustdesk.so; test -s x/base/lib/armeabi-v7a/librustdesk.so\n"
                "# Play requires 64-bit libraries to load on devices with 16 KB memory pages.\n"
                "bad=0; for so in x/base/lib/arm64-v8a/*.so; do\n"
                "  a=$(readelf -lW \"$so\" | awk '$1==\"LOAD\"{print $NF}' | sort -u | head -1); echo \"$(basename \"$so\") $a\"\n"
                '  [ $((a)) -ge 16384 ] || bad=1\n'
                "done\n"
                '[ "$bad" = 0 ] || { echo "::error::A 64-bit library is not aligned to 16 KB"; exit 1; }\n'},
               {"name": "Upload", "uses": up, "with": {"name": f"{APP}-play-bundle", "path": "out/*.aab", "if-no-files-found": "error"}},
               {"name": "Remove the upload key", "if": "always()", "shell": "bash", "run": 'rm -rf "$RUNNER_TEMP/key" flutter/android/key.properties\n'}]}

    li = adapt(jobs["build-rustdesk-linux"], co, [
        "Publish debian/rpm package", "Upload deb", "Patch archlinux PKGBUILD", "Build archlinux package",
        "Check the archlinux package carries libdrmtap", "Publish archlinux package"])
    li["needs"], li["if"] = ["bridge"], "inputs.linux"
    li["name"] = "linux ${{ matrix.job.arch }}"
    li["strategy"]["matrix"]["job"] = [x for x in li["strategy"]["matrix"]["job"] if x["arch"] == "x86_64"]
    j = li["strategy"]["matrix"]["job"][0]
    li["runs-on"] = j.pop(True)       # upstream's key is a bare `on`, which YAML reads as true
    s = step(li, "Build rustdesk")
    # apply.py names the packages and their folders after the app.
    r = sub(s["with"]["run"], "in rustdesk*??.deb", f"in {SLUG}*??.deb")
    r = sub(r, "in rustdesk*??.rpm", f"in {SLUG}*??.rpm", 2)
    r = sub(r, 'grep -qx /usr/lib/rustdesk/', f'grep -qx /usr/lib/{SLUG}/')
    s["with"]["githubToken"] = "${{ github.token }}"
    r = sub(r, '"${{ inputs.upload-artifact }}" == "false"', '"tests" == "skipped"')
    s["with"]["run"] = sub(r, "python3 ./build.py --flutter --skip-cargo\n", "python3 ./build.py --flutter --skip-cargo || exit 1\n")
    s = step(li, "Check the deb carries libdrmtap")
    r = sub(s["run"], "debs=(rustdesk-", f"debs=({SLUG}-")
    s["run"] = r.replace("usr/lib/rustdesk", f"usr/lib/{SLUG}").replace("usr/share/rustdesk", f"usr/share/{SLUG}")
    li["steps"] += [
        {"name": "Name the packages", "shell": "bash", "run":
            "set -euo pipefail\nmkdir out\n"
            f"cp {SLUG}-*-x86_64.deb out/{APP}-${{{{ env.VERSION }}}}-linux-x86_64.deb\n"
            f"cp $(ls {SLUG}-*.rpm | grep -v suse) out/{APP}-${{{{ env.VERSION }}}}-linux-x86_64.rpm\n"
            f"cp {SLUG}-*-suse.rpm out/{APP}-${{{{ env.VERSION }}}}-linux-x86_64-suse.rpm\n"
            "ls -l out; dpkg-deb -I out/*.deb\n"},
        {"name": "Upload", "uses": up, "with": {"name": f"{APP}-linux-x86_64", "path": "out/*", "if-no-files-found": "error"}}]

    mac = adapt(jobs["build-for-macOS"], co, [
        "Import the codesign cert", "Check sign and import sign key", "Import notarize key", "Install rcodesign tool",
        "Run the Dart tests", "Test verified updates", "Run the Rust tests", "Upload unsigned macOS app",
        "Codesign app and create signed dmg", "Rename rustdesk", "Upload signed macOS DMG", "Publish DMG package"])
    mac["needs"], mac["if"] = ["bridge"], "inputs.macos"
    mac["name"] = "macos ${{ matrix.job.arch }}"
    # Homebrew has no ready-made llvm for Intel Macs any more and would compile it for hours.
    # Xcode brings the one part that is needed, libclang.
    s = step(mac, "Install build runtime")
    s["run"] = sub(s["run"], "brew install llvm create-dmg\n",
        'if [ "${{ matrix.job.arch }}" = "x86_64" ]; then\n'
        '  export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK=1\n'
        '  lib="$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain/usr/lib"\n'
        '  test -f "$lib/libclang.dylib"\n'
        '  echo "LIBCLANG_PATH=$lib" >> "$GITHUB_ENV"\n'
        '  brew install create-dmg\n'
        'else\n  brew install llvm create-dmg\nfi\n')
    s = step(mac, "create unsigned dmg")
    r = sub(s["run"], "RustDesk.app", f"{APP}.app", 3)
    s["run"] = sub(r, " rustdesk-${{", f" {APP}-${{{{").replace("}}-${{ matrix.job.arch }}.dmg", "}}-macos-${{ matrix.job.arch == 'aarch64' && 'apple-silicon' || 'intel' }}.dmg")
    # build.py adds a program after Xcode has sealed the app. macOS calls an app with a broken seal "damaged"
    # and offers no way around that, so seal it again. There is no Apple certificate yet, hence "-".
    app = f"flutter/build/macos/Build/Products/Release/{APP}.app"
    mac["steps"].insert(mac["steps"].index(s), {"name": "Seal the app again", "shell": "bash", "run":
        "set -euo pipefail\n"
        f'app="{app}"\n'
        'codesign --force --deep --sign - "$app"\n'
        'codesign --force --sign - --entitlements flutter/macos/Runner/Release.entitlements "$app"\n'
        'codesign --verify --deep --strict --verbose=2 "$app"\n'
        'codesign -d --entitlements - "$app" | grep -c audio-input\n'
        f'v=$("$app/Contents/MacOS/{APP}" --version | tail -1); echo "version $v"; [ "$v" = "$VERSION" ]\n'
        'defaults read "$PWD/$app/Contents/Info" CFBundleIdentifier\n'})
    mac["steps"].append({"name": "Upload", "uses": up, "with": {"name": f"{APP}-macos-${{{{ matrix.job.arch }}}}", "path": f"{APP}-*.dmg", "if-no-files-found": "error"}})

    source = adapt({"runs-on": "ubuntu-24.04", "steps": [{"name": "Checkout source code", "uses": co}]}, co, [])
    source["steps"] += [
        {"name": "Pack the source that belongs to this build", "run":
            f"cp .altair/upstream.json ALTAIR-UPSTREAM.json\nmkdir -p /tmp/out\n"
            f"tar --exclude=.git --exclude=.altair --transform 's,^\\.,{APP.lower()}-{ver}-source,' -czf /tmp/out/{APP}-{ver}-source.tar.gz .\n"},
        {"name": "Upload", "uses": up, "with": {"name": f"{APP}-source", "path": "/tmp/out/*.tar.gz", "if-no-files-found": "error"}}]

    env = {**br["env"], **wf["env"]}
    if any(k in wf["env"] and wf["env"][k] != v for k, v in br["env"].items()):
        sys.exit("bridge.yml and flutter-build.yml disagree on a tool version")
    env = {k: v for k, v in env.items() if k not in ("TAG_NAME", "MACOS_P12_BASE64", "PUBLISH_UPDATE_METADATA", "SIGN_BASE_URL")}
    env["UPLOAD_ARTIFACT"] = "true"
    flag = lambda text, default: {"description": text, "type": "boolean", "default": default}
    return {
        "name": f"Build {APP}",
        "on": {"workflow_dispatch": {"inputs": {
            "windows": flag("Windows x64 installer", True), "linux": flag("Linux packages", False), "macos": flag("Mac apps", False), "android": flag("Android APK", False),
            "play": flag("Android bundle for Google Play", False),
            "allow-missing-key": flag("Test build without a relay key", False)}}},
        "permissions": {"contents": "read"},
        "concurrency": {"group": "build-${{ github.ref }}-w${{ inputs.windows }}-l${{ inputs.linux }}-m${{ inputs.macos }}-a${{ inputs.android }}-p${{ inputs.play }}", "cancel-in-progress": True},
        "env": env,
        "jobs": {"bridge": bridge, "topmost-window": topjob, "windows": win, "linux": li, "macos": mac, "android": an, "play": play, "source": source},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, type=Path)
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args()
    text = "# Generated by scripts/gen_workflow.py. Do not edit by hand.\n" + yaml.dump(build(a.src), Dumper=Dumper, sort_keys=False, width=1000, allow_unicode=True)
    out = ROOT / ".github/workflows/build.yml"
    if a.check:
        if not out.exists() or out.read_text() != text:
            sys.exit("build.yml is out of date: run scripts/gen_workflow.py")
        print("build.yml is up to date")
    else:
        out.write_text(text); print("wrote", out.relative_to(ROOT))


if __name__ == "__main__":
    main()
