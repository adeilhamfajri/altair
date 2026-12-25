// Physical key (KeyboardEvent.code) -> [Windows scan code, X11 key code, macOS virtual key].
// Position based, so the remote computer applies its own keyboard layout.
const T = `Backquote 29 49 50|Digit1 2 10 18|Digit2 3 11 19|Digit3 4 12 20|Digit4 5 13 21|Digit5 6 14 23|Digit6 7 15 22|Digit7 8 16 26|Digit8 9 17 28|Digit9 a 18 25|Digit0 b 19 29|Minus c 20 27|Equal d 21 24|Backspace e 22 51
Tab f 23 48|KeyQ 10 24 12|KeyW 11 25 13|KeyE 12 26 14|KeyR 13 27 15|KeyT 14 28 17|KeyY 15 29 16|KeyU 16 30 32|KeyI 17 31 34|KeyO 18 32 31|KeyP 19 33 35|BracketLeft 1a 34 33|BracketRight 1b 35 30|Backslash 2b 51 42
CapsLock 3a 66 57|KeyA 1e 38 0|KeyS 1f 39 1|KeyD 20 40 2|KeyF 21 41 3|KeyG 22 42 5|KeyH 23 43 4|KeyJ 24 44 38|KeyK 25 45 40|KeyL 26 46 37|Semicolon 27 47 41|Quote 28 48 39|Enter 1c 36 36
ShiftLeft 2a 50 56|IntlBackslash 56 94 10|KeyZ 2c 52 6|KeyX 2d 53 7|KeyC 2e 54 8|KeyV 2f 55 9|KeyB 30 56 11|KeyN 31 57 45|KeyM 32 58 46|Comma 33 59 43|Period 34 60 47|Slash 35 61 44|ShiftRight 36 62 60
ControlLeft 1d 37 59|MetaLeft e05b 133 55|AltLeft 38 64 58|Space 39 65 49|AltRight e038 108 61|MetaRight e05c 134 54|ContextMenu e05d 135 110|ControlRight e01d 105 62
Escape 1 9 53|F1 3b 67 122|F2 3c 68 120|F3 3d 69 99|F4 3e 70 118|F5 3f 71 96|F6 40 72 97|F7 41 73 98|F8 42 74 100|F9 43 75 101|F10 44 76 109|F11 57 95 103|F12 58 96 111
PrintScreen e037 107 105|ScrollLock 46 78 107|Insert e052 118 114|Delete e053 119 117|Home e047 110 115|End e04f 115 119|PageUp e049 112 116|PageDown e051 117 121|ArrowUp e048 111 126|ArrowDown e050 116 125|ArrowLeft e04b 113 123|ArrowRight e04d 114 124
NumLock 45 77 71|NumpadDivide e035 106 75|NumpadMultiply 37 63 67|NumpadSubtract 4a 82 78|NumpadAdd 4e 86 69|NumpadEnter e01c 104 76|NumpadDecimal 53 91 65|Numpad0 52 90 82|Numpad1 4f 87 83|Numpad2 50 88 84|Numpad3 51 89 85|Numpad4 4b 83 86|Numpad5 4c 84 87|Numpad6 4d 85 88|Numpad7 47 79 89|Numpad8 48 80 91|Numpad9 49 81 92
IntlRo 73 97 94|IntlYen 7d 132 93`;
const table = new Map(T.split(/[|\n]/).map((r) => { const [c, w, x, m] = r.split(' '); return [c, { Windows: parseInt(w, 16), Linux: +x, 'Mac OS': +m }]; }));
export const isNumpad = (code) => /^Numpad/.test(code);
/** Key code for the remote platform; undefined when there is none. */
export const keyCode = (platform, code) => table.get(code)?.[platform];
export const known = [...table.keys()];
