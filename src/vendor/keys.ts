/**
 * Key matching and picker action helpers vendored from
 * `@oh-my-pi/pi-coding-agent@19.8.2` (MIT): `config/keybindings/matchers`,
 * `config/keybindings/key-id`, `ui/overlays/pickers/select-sheet`, and
 * `ui/keys/hints`. The extension passes the host's keybindings manager from
 * `ctx.ui.custom`; the built-in defaults apply when it is absent.
 */
import type { KeyEvent } from "@oh-my-pi/pi-tui";
import { kbdKeys } from "@oh-my-pi/pi-tui/theme/keys";

export interface PickerKeybindings {
	keysFor(action: string): readonly string[];
	matches(event: KeyEvent, action: string): boolean;
	matchesId(id: string, action: string): boolean;
}

const MODIFIER_ORDER = ["ctrl", "alt", "shift", "super"] as const;
type ModifierName = (typeof MODIFIER_ORDER)[number];

const SHIFTED_SYMBOLS: Readonly<Record<string, true>> = {
	"!": true,
	"@": true,
	"#": true,
	"$": true,
	"%": true,
	"^": true,
	"&": true,
	"*": true,
	"(": true,
	")": true,
	"_": true,
	"+": true,
	"{": true,
	"}": true,
	"|": true,
	":": true,
	"<": true,
	">": true,
	"?": true,
	"~": true,
};

const KEY_NAMES: Readonly<Record<string, string>> = {
	esc: "escape",
	return: "enter",
	pageup: "pageUp",
	pagedown: "pageDown",
};

function modifierAt(key: string, offset: number, modifier: string): number {
	const end = offset + modifier.length;
	if (key.length <= end + 1 || key[end] !== "+") return 0;
	return key.slice(offset, end).toLowerCase() === modifier ? modifier.length + 1 : 0;
}

/** The pi-tui `KeyEvent` id a configured chord stands for. */
export function canonicalKeyId(key: string): string {
	const modifiers = new Set<ModifierName>();
	let offset = 0;
	for (let found = true; found; ) {
		found = false;
		for (const modifier of MODIFIER_ORDER) {
			const length = modifierAt(key, offset, modifier);
			if (length === 0) continue;
			modifiers.add(modifier);
			offset += length;
			found = true;
			break;
		}
	}
	const raw = key.slice(offset);
	const lower = raw.toLowerCase();
	const base = KEY_NAMES[lower] ?? lower;
	if (/^[A-Z]$/.test(raw)) modifiers.add("shift");
	if (modifiers.size === 1 && modifiers.has("shift") && SHIFTED_SYMBOLS[base] === true) return base;
	let id = "";
	for (const modifier of MODIFIER_ORDER) if (modifiers.has(modifier)) id += `${modifier}+`;
	return id + base;
}

const DEFAULT_KEY_MAP: Readonly<Record<string, readonly string[]>> = {
	"tui.select.up": ["up"],
	"tui.select.down": ["down"],
	"tui.select.pageUp": ["pageUp"],
	"tui.select.pageDown": ["pageDown"],
	"tui.select.confirm": ["enter"],
	"tui.select.cancel": ["escape", "ctrl+c"],
	"app.tools.expand": ["ctrl+o"],
};

const DEFAULT_KEYBINDINGS: PickerKeybindings = {
	keysFor: action => DEFAULT_KEY_MAP[action] ?? [],
	matches: (event, action) =>
		event.kind !== "release" &&
		(DEFAULT_KEY_MAP[action] ?? []).some(key => canonicalKeyId(key) === event.id),
	matchesId: (id, action) => (DEFAULT_KEY_MAP[action] ?? []).some(key => canonicalKeyId(key) === id),
};

export function appToolsExpandKeys(keybindings?: PickerKeybindings): readonly string[] {
	const keys = (keybindings ?? DEFAULT_KEYBINDINGS).keysFor("app.tools.expand");
	return keys.length > 0 ? keys : ["ctrl+o"];
}

export function matchesAnyKey(event: KeyEvent, keys: readonly string[]): boolean {
	if (event.kind === "release") return false;
	for (const key of keys) if (canonicalKeyId(key) === event.id) return true;
	return false;
}

export function matchesSelectCancel(event: KeyEvent | string, keybindings?: PickerKeybindings): boolean {
	const bindings = keybindings ?? DEFAULT_KEYBINDINGS;
	if (typeof event === "string") return bindings.matchesId(event, "tui.select.cancel");
	return bindings.matches(event, "tui.select.cancel");
}

const SELECT_IDS = [
	["tui.select.up", "up"],
	["tui.select.down", "down"],
	["tui.select.pageUp", "pageUp"],
	["tui.select.pageDown", "pageDown"],
	["tui.select.confirm", "enter"],
] as const;

/** `event`'s id through the selector keymap, for a `switch` on key ids. */
export function selectKeyId(event: KeyEvent | string, keybindings?: PickerKeybindings): string {
	if (typeof event !== "string" && event.kind === "release") return "";
	const bindings = keybindings ?? DEFAULT_KEYBINDINGS;
	const pressed = typeof event === "string" ? event : event.id;
	for (const [action, id] of SELECT_IDS) if (bindings.matchesId(pressed, action)) return id;
	for (const [, id] of SELECT_IDS) if (pressed === id) return "";
	return pressed;
}

/** Keycaps of the selector cancel key (`tui.select.cancel`, Escape by default). */
export function cancelKbd(keybindings?: PickerKeybindings): string[] {
	const keys = (keybindings ?? DEFAULT_KEYBINDINGS).keysFor("tui.select.cancel");
	return kbdKeys(canonicalKeyId(keys[0] ?? "escape"));
}

/** Keycaps as a picker action carries them: Escape is the wire's `esc` keycap. */
export function pickerKeys(keys: readonly string[]): string[] {
	return keys.map(key => (key === "escape" ? "esc" : key));
}

export interface PickerAction {
	id: string;
	label: string;
	keys?: string[];
	primary?: boolean;
	danger?: boolean;
	end?: boolean;
	on?: boolean;
	head?: boolean;
	icon?: string;
	disabled?: string | true;
}

/** A picker action button. */
export function pickerAction(
	id: string,
	label: string,
	key: string | readonly string[] | undefined,
	extra?: Omit<PickerAction, "id" | "label" | "keys">,
): PickerAction {
	const keys = key === undefined ? undefined : pickerKeys(typeof key === "string" ? [key] : key);
	return { id, label, ...(keys ? { keys } : {}), ...extra };
}

/** The `Close` action every sheet ends its bar with, on the selector cancel key. */
export function closeAction(label = "Close", keybindings?: PickerKeybindings): PickerAction {
	return pickerAction("close", label, cancelKbd(keybindings), { end: true });
}
