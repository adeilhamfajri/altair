// Altair: posters for free use of the desktop app, the same rules as in the browser version.
// One poster, then some minutes of use, a reminder, the next poster. Only windows in which this
// person controls another computer show them; a computer that is being controlled never does.
// Pro accounts see none. If the server cannot be reached, nobody waits.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:desktop_multi_window/desktop_multi_window.dart';
import 'package:flutter/material.dart';
import 'package:flutter_hbb/consts.dart';
import 'package:flutter_hbb/desktop/pages/file_manager_page.dart';
import 'package:flutter_hbb/desktop/pages/remote_page.dart';
import 'package:flutter_hbb/desktop/pages/terminal_page.dart';
import 'package:flutter_hbb/desktop/pages/view_camera_page.dart';
import 'package:flutter_hbb/desktop/widgets/tabbar_widget.dart';
import 'package:flutter_hbb/main.dart';
import 'package:flutter_hbb/models/model.dart';
import 'package:flutter_hbb/models/platform_model.dart';
import 'package:flutter_hbb/models/state_model.dart';
import 'package:flutter_hbb/utils/multi_window_manager.dart';
import 'package:get/get.dart';
import 'package:url_launcher/url_launcher_string.dart';

const _kPass = 'altair-pass-until'; // free use is paid for until this moment; shared by all windows
const _kPro = 'altair-pro-until'; // the last known end of Pro, for when the server does not answer
const _kNoAds = Duration(minutes: 10); // how long to leave people alone when there is nothing to show
const _kLongestPass = Duration(minutes: 240); // the most an admin can set; more means the clock moved
const _kWait = Duration(seconds: 8);
const _kMaxImage = 4 * 1024 * 1024;

bool get _adWindow =>
    kWindowType == WindowType.RemoteDesktop ||
    kWindowType == WindowType.FileTransfer ||
    kWindowType == WindowType.ViewCamera ||
    kWindowType == WindowType.Terminal;

/// Puts the poster over everything in a window, menus and dialogs included.
Widget altairAds(Widget child) => _adWindow ? _AltairAds(child: child) : child;

/// Indonesian for people in Indonesia: by language, by region, or by the clock of western Indonesia
/// when the language is not one of its neighbours on the same clock.
bool _indonesian() {
  final l = Platform.localeName.toLowerCase().replaceAll('-', '_');
  if (l.startsWith('id') || l.contains('_id')) return true;
  return DateTime.now().timeZoneOffset == const Duration(hours: 7) &&
      !RegExp(r'^(th|vi|km|lo|ru|mn)').hasMatch(l) &&
      !RegExp(r'_(th|vn|kh|la|ru|mn)').hasMatch(l);
}

class _Config {
  final int seconds, minutes, warn;
  final List<Map<String, dynamic>> posters;
  _Config(this.seconds, this.minutes, this.warn, this.posters);

  static _Config? parse(dynamic j) {
    if (j is! Map || j['on'] != true || j['posters'] is! List) return null;
    int n(String k, int min, int max, int or) =>
        j[k] is num ? (j[k] as num).toInt().clamp(min, max) : or;
    final p = (j['posters'] as List)
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .where((e) => e['wide'] is String && (e['wide'] as String).startsWith('/'))
        .toList();
    if (p.isEmpty) return null;
    return _Config(n('seconds', 5, 120, 60), n('minutes', 1, 240, 10), n('warn', 10, 300, 60), p);
  }
}

class _Net {
  // Windows fetches root certificates only when something asks for them, so a new PC may not have
  // the one our server uses. These are the public roots of Let's Encrypt.
  static HttpClient _client() {
    final c = SecurityContext(withTrustedRoots: true);
    for (final pem in _roots) {
      try {
        c.setTrustedCertificatesBytes(utf8.encode(pem));
      } catch (_) {} // already there
    }
    return HttpClient(context: c)..connectionTimeout = _kWait;
  }

  static Future<(int, Uint8List)> _send(String method, String url, {String? token}) async {
    final c = _client();
    try {
      return await () async {
        final q = await c.openUrl(method, Uri.parse(url));
        if (token != null) q.headers.set('Authorization', 'Bearer $token');
        if (method == 'POST') {
          q.headers.contentType = ContentType.json;
          q.write('{}');
        }
        final r = await q.close();
        final b = BytesBuilder(copy: false);
        await for (final part in r) {
          b.add(part);
          if (b.length > _kMaxImage) throw const HttpException('too large');
        }
        return (r.statusCode, b.takeBytes());
      }()
          .timeout(_kWait);
    } finally {
      c.close(force: true);
    }
  }

  static Future<bool> isPro(String api, String token) async {
    if (token.isEmpty) return false;
    final now = DateTime.now().millisecondsSinceEpoch;
    try {
      final (code, body) = await _send('POST', '$api/api/currentUser', token: token);
      if (code == 401) return false;
      if (code == 200) {
        final v = jsonDecode(utf8.decode(body));
        final end = v is Map && v['pro_until'] is num ? (v['pro_until'] as num).toInt() : 0;
        await bind.mainSetLocalOption(key: _kPro, value: '$end');
        return end > now;
      }
    } catch (e) {
      debugPrint('altair ads: account: $e');
    }
    return (int.tryParse(bind.mainGetLocalOption(key: _kPro)) ?? 0) > now;
  }

  /// What to show, or null when this person sees no posters now.
  static Future<_Config?> config() async {
    final api = await bind.mainGetApiServer();
    if (!api.startsWith('http')) return null;
    if (await isPro(api, bind.mainGetLocalOption(key: 'access_token'))) return null;
    try {
      final (code, body) = await _send('GET', '$api/auth/ads');
      return code == 200 ? _Config.parse(jsonDecode(utf8.decode(body))) : null;
    } catch (e) {
      debugPrint('altair ads: $e');
      return null;
    }
  }

  static Future<ui.Image?> image(String path) async {
    try {
      final (code, body) = await _send('GET', '${await bind.mainGetApiServer()}$path');
      if (code != 200) return null;
      final codec = await ui.instantiateImageCodec(body);
      return (await codec.getNextFrame()).image;
    } catch (e) {
      debugPrint('altair ads: poster: $e');
      return null;
    }
  }
}

class _AltairAds extends StatefulWidget {
  final Widget child;
  const _AltairAds({required this.child});
  @override
  State<_AltairAds> createState() => _AltairAdsState();
}

class _AltairAdsState extends State<_AltairAds> {
  final _id = _indonesian();
  Timer? _timer;
  bool _busy = false, _followed = false;
  _Config? _config;
  int _lookedFor = -1; // the pass for which the coming reminder was already checked
  String _token = '';
  ui.Image? _image; // set while a poster is up
  String _link = '';
  double _seen = 0;
  DateTime _last = DateTime.now();
  int? _left; // seconds, while the reminder is up

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(milliseconds: 250), (_) => _tick());
  }

  @override
  void dispose() {
    _timer?.cancel();
    _image?.dispose();
    super.dispose();
  }

  DesktopTabController? get _tabs =>
      Get.isRegistered<DesktopTabController>() ? Get.find<DesktopTabController>() : null;

  static FFI? _session(TabInfo t) {
    final page = t.page;
    try {
      if (page is RemotePage) return page.ffi;
      if (page is FileManagerPage) return page.ffi;
      if (page is ViewCameraPage) return page.ffi;
      if (page is TerminalPage) return page.ffi;
    } catch (_) {} // not on the screen yet
    return null;
  }

  /// Nobody watches a poster only to learn that the other computer is off or the password is wrong.
  bool get _connected =>
      _tabs?.state.value.tabs.any((t) => _session(t)?.ffiModel.pi.isSet.value ?? false) ?? false;

  int get _until {
    final v = int.tryParse(bind.mainGetLocalOption(key: _kPass)) ?? 0;
    final far = DateTime.now().add(_kLongestPass + const Duration(minutes: 1));
    return v > far.millisecondsSinceEpoch ? 0 : v;
  }

  Future<void> _pass(Duration d) => bind.mainSetLocalOption(
      key: _kPass, value: '${DateTime.now().add(d).millisecondsSinceEpoch}');

  void _set({ui.Image? image, int? left}) {
    if (!mounted) return;
    final old = _image;
    setState(() {
      _image = image;
      _left = left;
    });
    if (old != null && old != image) {
      WidgetsBinding.instance.addPostFrameCallback((_) => old.dispose());
    }
  }

  Future<void> _tick() async {
    if (_busy) return;
    _busy = true;
    try {
      await _step();
    } catch (e) {
      debugPrint('altair ads: $e');
    } finally {
      _busy = false;
    }
  }

  Future<void> _step() async {
    final now = DateTime.now();
    final passed = now.difference(_last).inMilliseconds.clamp(0, 1000) / 1000;
    _last = now;
    // Closed windows are kept for the next session, so an empty one counts as closed.
    if ((_tabs?.length ?? 0) == 0) {
      if (_image != null || _left != null) _set();
      return;
    }
    final until = _until, left = until - now.millisecondsSinceEpoch;

    if (_image != null) {
      if (left > 0) return _set(); // watched in another window
      final token = bind.mainGetLocalOption(key: 'access_token');
      if (token != _token) {
        // Somebody signed in while the poster is up; perhaps they have Pro.
        _token = token;
        if (await _Net.config() == null) {
          await _pass(_kNoAds);
          return _set();
        }
      }
      // Time counts while the poster can be seen, or while the person looks at what it links to.
      if (_followed || !await WindowController.fromWindowId(kWindowId!).isMinimized()) {
        if (mounted) setState(() => _seen += passed);
      }
      return;
    }

    if (left > 0) {
      if (left <= 330 * 1000 && _lookedFor != until) {
        _lookedFor = until;
        _config = await _Net.config();
      }
      final c = _config, s = (left / 1000).ceil();
      final show = c != null && s <= c.warn ? s : null;
      if (show != _left) _set(left: show);
      return;
    }

    // Time is up: the next poster, or some peace if there is none.
    if (_left != null) _set();
    if (!_connected) return;
    _token = bind.mainGetLocalOption(key: 'access_token');
    final c = _config = await _Net.config();
    if (c == null) {
      await _pass(_kNoAds);
      return _set();
    }
    final lang = _id ? 'id' : 'en';
    final mine = c.posters.where((p) => (p['lang'] ?? '') == '' || p['lang'] == lang).toList();
    final some = mine.isEmpty ? c.posters : mine;
    final p = some[Random().nextInt(some.length)];
    final image = await _Net.image(p['wide']);
    if (image == null) {
      await _pass(_kNoAds);
      return _set();
    }
    final link = p['link'];
    _link = link is String && link.startsWith('https://') ? link : '';
    _seen = 0;
    _followed = false;
    _last = DateTime.now();
    _freeMouse();
    _set(image: image);
  }

  /// A session may hold the mouse for games; the poster needs it back.
  void _freeMouse() {
    for (final t in _tabs?.state.value.tabs ?? const <TabInfo>[]) {
      final input = _session(t)?.inputModel;
      if (input != null && input.relativeMouseMode.value) input.setRelativeMouseMode(false);
    }
  }

  Future<void> _continue() async {
    final c = _config;
    if (c == null || _seen < c.seconds) return;
    await _pass(Duration(minutes: c.minutes));
    _set();
  }

  Future<void> _disconnect() async {
    if (stateGlobal.fullscreen.isTrue) stateGlobal.setFullscreen(false);
    _tabs?.clear();
    _set();
    await WindowController.fromWindowId(kWindowId!).hide();
    await rustDeskWinManager.call(WindowType.Main, kWindowEventHide, {'id': kWindowId!});
  }

  String _t(String id, String en) => _id ? id : en;

  @override
  Widget build(BuildContext context) {
    final up = _image != null;
    return Stack(fit: StackFit.expand, children: [
      // Without focus nothing typed under the poster reaches the other computer.
      ExcludeFocus(excluding: up, child: widget.child),
      if (up) _poster(),
      if (!up && _left != null) _reminder(_left!),
    ]);
  }

  Widget _reminder(int s) {
    final clock = '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';
    final n = _config?.seconds ?? 60;
    return Positioned(
      left: 16,
      right: 16,
      bottom: 28,
      child: IgnorePointer(
        child: Center(
          child: Material(
            color: const Color(0xF20A0F1F),
            shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(10),
                side: const BorderSide(color: Color(0xFF34407A))),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 11),
              child: Text(
                _t('Waktu gratis habis dalam $clock. Setelah iklan $n detik, kamu lanjut dari posisi terakhir.',
                    'Free time ends in $clock. After a $n-second ad you continue where you left off.'),
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.white, fontSize: 14),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _poster() {
    final c = _config!;
    final wait = max(0, (c.seconds - _seen).ceil());
    final next = wait > 0 ? _t('Lanjut dalam $wait', 'Continue in $wait') : _t('Lanjut', 'Continue');
    const line = Color(0xFF34407A), soft = Color(0xFFB9C6F2), cyan = Color(0xFF67E8F9);
    final outlined = OutlinedButton.styleFrom(
        foregroundColor: Colors.white,
        backgroundColor: Colors.transparent,
        side: const BorderSide(color: line),
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14));
    return MouseRegion(
      opaque: true,
      cursor: SystemMouseCursors.basic,
      child: Material(
        color: const Color(0xFF0A0F1F),
        child: Column(children: [
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onPanStart: (_) => WindowController.fromWindowId(kWindowId!).startDragging(),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(20, 14, 20, 10),
              child: Row(children: [
                Text(_t('Iklan', 'Ad'), style: const TextStyle(color: soft, fontSize: 14)),
                const Spacer(),
                TextButton(
                  onPressed: () => launchUrlString('https://altairremote.com/pricing'),
                  style: TextButton.styleFrom(foregroundColor: cyan),
                  child: Text(_t('Tanpa iklan dengan Altair Pro', 'No ads with Altair Pro')),
                ),
              ]),
            ),
          ),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20),
              child: Center(
                child: MouseRegion(
                  cursor: _link.isEmpty ? MouseCursor.defer : SystemMouseCursors.click,
                  child: GestureDetector(
                    onTap: _link.isEmpty
                        ? null
                        : () {
                            _followed = true;
                            launchUrlString(_link);
                          },
                    child: RawImage(image: _image, fit: BoxFit.contain, filterQuality: FilterQuality.medium),
                  ),
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 14, 20, 18),
            child: Wrap(
              spacing: 12,
              runSpacing: 10,
              alignment: WrapAlignment.center,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                Text(
                    _t('Setelah ini kamu bisa memakai Altair ${c.minutes} menit.',
                        'Then you have ${c.minutes} minutes of free use.'),
                    style: const TextStyle(color: soft, fontSize: 14)),
                OutlinedButton(
                    onPressed: _disconnect, style: outlined, child: Text(_t('Putuskan', 'Disconnect'))),
                ElevatedButton(
                  onPressed: wait > 0 ? null : _continue,
                  style: ElevatedButton.styleFrom(
                      backgroundColor: cyan,
                      foregroundColor: const Color(0xFF060A1A),
                      disabledBackgroundColor: const Color(0xFF1B2347),
                      disabledForegroundColor: soft,
                      padding: const EdgeInsets.symmetric(horizontal: 22, vertical: 14)),
                  child: Text(next),
                ),
              ],
            ),
          ),
        ]),
      ),
    );
  }
}

const _roots = [
  """
-----BEGIN CERTIFICATE-----
MIIFazCCA1OgAwIBAgIRAIIQz7DSQONZRGPgu2OCiwAwDQYJKoZIhvcNAQELBQAw
TzELMAkGA1UEBhMCVVMxKTAnBgNVBAoTIEludGVybmV0IFNlY3VyaXR5IFJlc2Vh
cmNoIEdyb3VwMRUwEwYDVQQDEwxJU1JHIFJvb3QgWDEwHhcNMTUwNjA0MTEwNDM4
WhcNMzUwNjA0MTEwNDM4WjBPMQswCQYDVQQGEwJVUzEpMCcGA1UEChMgSW50ZXJu
ZXQgU2VjdXJpdHkgUmVzZWFyY2ggR3JvdXAxFTATBgNVBAMTDElTUkcgUm9vdCBY
MTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIBAK3oJHP0FDfzm54rVygc
h77ct984kIxuPOZXoHj3dcKi/vVqbvYATyjb3miGbESTtrFj/RQSa78f0uoxmyF+
0TM8ukj13Xnfs7j/EvEhmkvBioZxaUpmZmyPfjxwv60pIgbz5MDmgK7iS4+3mX6U
A5/TR5d8mUgjU+g4rk8Kb4Mu0UlXjIB0ttov0DiNewNwIRt18jA8+o+u3dpjq+sW
T8KOEUt+zwvo/7V3LvSye0rgTBIlDHCNAymg4VMk7BPZ7hm/ELNKjD+Jo2FR3qyH
B5T0Y3HsLuJvW5iB4YlcNHlsdu87kGJ55tukmi8mxdAQ4Q7e2RCOFvu396j3x+UC
B5iPNgiV5+I3lg02dZ77DnKxHZu8A/lJBdiB3QW0KtZB6awBdpUKD9jf1b0SHzUv
KBds0pjBqAlkd25HN7rOrFleaJ1/ctaJxQZBKT5ZPt0m9STJEadao0xAH0ahmbWn
OlFuhjuefXKnEgV4We0+UXgVCwOPjdAvBbI+e0ocS3MFEvzG6uBQE3xDk3SzynTn
jh8BCNAw1FtxNrQHusEwMFxIt4I7mKZ9YIqioymCzLq9gwQbooMDQaHWBfEbwrbw
qHyGO0aoSCqI3Haadr8faqU9GY/rOPNk3sgrDQoo//fb4hVC1CLQJ13hef4Y53CI
rU7m2Ys6xt0nUW7/vGT1M0NPAgMBAAGjQjBAMA4GA1UdDwEB/wQEAwIBBjAPBgNV
HRMBAf8EBTADAQH/MB0GA1UdDgQWBBR5tFnme7bl5AFzgAiIyBpY9umbbjANBgkq
hkiG9w0BAQsFAAOCAgEAVR9YqbyyqFDQDLHYGmkgJykIrGF1XIpu+ILlaS/V9lZL
ubhzEFnTIZd+50xx+7LSYK05qAvqFyFWhfFQDlnrzuBZ6brJFe+GnY+EgPbk6ZGQ
3BebYhtF8GaV0nxvwuo77x/Py9auJ/GpsMiu/X1+mvoiBOv/2X/qkSsisRcOj/KK
NFtY2PwByVS5uCbMiogziUwthDyC3+6WVwW6LLv3xLfHTjuCvjHIInNzktHCgKQ5
ORAzI4JMPJ+GslWYHb4phowim57iaztXOoJwTdwJx4nLCgdNbOhdjsnvzqvHu7Ur
TkXWStAmzOVyyghqpZXjFaH3pO3JLF+l+/+sKAIuvtd7u+Nxe5AW0wdeRlN8NwdC
jNPElpzVmbUq4JUagEiuTDkHzsxHpFKVK7q4+63SM1N95R1NbdWhscdCb+ZAJzVc
oyi3B43njTOQ5yOf+1CceWxG1bQVs5ZufpsMljq4Ui0/1lvh+wjChP4kqKOJ2qxq
4RgqsahDYVvTH9w7jXbyLeiNdd8XM2w9U/t7y0Ff/9yi0GE44Za4rF2LN9d11TPA
mRGunUHBcnWEvgJBQl9nJEiU0Zsnvgc/ubhPgXRR4Xq37Z0j4r7g1SgEEzwxA57d
emyPxgcYxn/eR44/KJ4EBs+lVDR3veyJm+kXQ99b21/+jh5Xos1AnX5iItreGCc=
-----END CERTIFICATE-----
""",
  """
-----BEGIN CERTIFICATE-----
MIICGzCCAaGgAwIBAgIQQdKd0XLq7qeAwSxs6S+HUjAKBggqhkjOPQQDAzBPMQsw
CQYDVQQGEwJVUzEpMCcGA1UEChMgSW50ZXJuZXQgU2VjdXJpdHkgUmVzZWFyY2gg
R3JvdXAxFTATBgNVBAMTDElTUkcgUm9vdCBYMjAeFw0yMDA5MDQwMDAwMDBaFw00
MDA5MTcxNjAwMDBaME8xCzAJBgNVBAYTAlVTMSkwJwYDVQQKEyBJbnRlcm5ldCBT
ZWN1cml0eSBSZXNlYXJjaCBHcm91cDEVMBMGA1UEAxMMSVNSRyBSb290IFgyMHYw
EAYHKoZIzj0CAQYFK4EEACIDYgAEzZvVn4CDCuwJSvMWSj5cz3es3mcFDR0HttwW
+1qLFNvicWDEukWVEYmO6gbf9yoWHKS5xcUy4APgHoIYOIvXRdgKam7mAHf7AlF9
ItgKbppbd9/w+kHsOdx1ymgHDB/qo0IwQDAOBgNVHQ8BAf8EBAMCAQYwDwYDVR0T
AQH/BAUwAwEB/zAdBgNVHQ4EFgQUfEKWrt5LSDv6kviejM9ti6lyN5UwCgYIKoZI
zj0EAwMDaAAwZQIwe3lORlCEwkSHRhtFcP9Ymd70/aTSVaYgLXTWNLxBo1BfASdW
tL4ndQavEi51mI38AjEAi/V3bNTIZargCyzuFJ0nN6T5U6VR5CmD1/iQMVtCnwr1
/q4AaOeMSQ+2b1tbFfLn
-----END CERTIFICATE-----
""",
];
