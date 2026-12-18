// Slash command `/copy-rendered-md [N]`: copy a user or assistant message to
// the Windows clipboard as rich HTML (for Microsoft Teams) with the original
// Markdown as the plain-text fallback. With no argument in the TUI, show an
// interactive picker of text-bearing messages. WSL2 and native Windows are
// supported through Windows PowerShell; omp's extension API only offers
// plain-text clipboard writes, and native Linux/macOS rich clipboard tools are
// not reliable here.

import { existsSync, readFileSync } from "node:fs";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

type NotifyLevel = "info" | "warning" | "error";
export type CopyRenderedMdMode = "tui" | "rpc" | "json" | "print";

export interface CopyRenderedMdPickerOption {
	label: string;
	description?: string;
}

export interface CopyRenderedMdDialogOptions {
	initialIndex?: number;
	helpText?: string;
	outline?: boolean;
}

export interface CopyRenderedMdContext {
	mode: CopyRenderedMdMode;
	sessionManager: { getBranch(): readonly unknown[] };
	ui: {
		notify(message: string, level?: NotifyLevel): void;
		select(
			title: string,
			options: (string | CopyRenderedMdPickerOption)[],
			dialogOptions?: CopyRenderedMdDialogOptions,
		): Promise<string | undefined>;
	};
}

export interface CopyRenderedMdDependencies {
	writeClipboard?: (cfHtml: string, plainText: string) => Promise<void>;
}

export type SelectableMessageRole = "user" | "assistant";

export interface SelectableMessage {
	role: SelectableMessageRole;
	text: string;
}

export interface SelectedMessage extends SelectableMessage {
	ordinal: number;
	total: number;
}

class CommandError extends Error {}

const USAGE =
	"Usage: /copy-rendered-md [N] where N is a positive integer (1 = latest message with text); omit N in TUI mode to pick interactively.";
const NO_MESSAGES_MESSAGE = "No messages with text found in this session.";
export const PICKER_TITLE = "Copy rendered Markdown — select a message";
const PICKER_HELP_TEXT = "↑/↓ select · Enter copy · Esc cancel";
const PICKER_PREVIEW_LENGTH = 80;
const POWERSHELL_TIMEOUT_MS = 15_000;

const CLIPBOARD_PS_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
	Add-Type -AssemblyName System.Windows.Forms
	$raw = [Console]::In.ReadToEnd()
	if ([string]::IsNullOrWhiteSpace($raw)) { throw 'No clipboard payload received on stdin.' }
	$json = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($raw.Trim()))
	$payload = $json | ConvertFrom-Json
	$data = New-Object System.Windows.Forms.DataObject
	# Pass CF_HTML as UTF-8 bytes: the string overload encodes with the system
	# ANSI code page and mangles emoji/non-Latin text.
	$htmlStream = New-Object System.IO.MemoryStream(,[System.Text.Encoding]::UTF8.GetBytes([string]$payload.html))
	$data.SetData([System.Windows.Forms.DataFormats]::Html, $htmlStream)
	$data.SetData([System.Windows.Forms.DataFormats]::UnicodeText, [string]$payload.text)
	[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
} catch {
	[Console]::Error.WriteLine($_.Exception.Message)
	exit 1
}`;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function parseReplyOrdinal(args: string): { ok: true; ordinal: number } | { ok: false; message: string } {
	const raw = args.trim();
	if (raw === "") return { ok: true, ordinal: 1 };
	if (!/^\d+$/.test(raw)) {
		return { ok: false, message: `Invalid argument "${raw}" for /copy-rendered-md. ${USAGE}` };
	}
	const ordinal = Number(raw);
	if (!Number.isSafeInteger(ordinal) || ordinal < 1) {
		return { ok: false, message: `Invalid argument "${raw}" for /copy-rendered-md. ${USAGE}` };
	}
	return { ok: true, ordinal };
}

export function extractMessageText(message: unknown): string {
	if (!message || typeof message !== "object" || !("content" in message)) return "";
	const content = message.content;
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		if (!("type" in block) || block.type !== "text") continue;
		if (!("text" in block) || typeof block.text !== "string" || block.text.trim() === "") continue;
		parts.push(block.text);
	}
	return parts.join("\n\n").trim();
}

export function collectSelectableMessages(entries: readonly unknown[]): SelectableMessage[] {
	const messages: SelectableMessage[] = [];
	for (const entry of entries) {
		if (!entry || typeof entry !== "object") continue;
		if (!("type" in entry) || entry.type !== "message") continue;
		if (!("message" in entry) || !entry.message || typeof entry.message !== "object") continue;
		const message = entry.message;
		if (!("role" in message) || (message.role !== "user" && message.role !== "assistant")) continue;
		const text = extractMessageText(message);
		if (text) messages.push({ role: message.role, text });
	}
	return messages;
}

function selectMessageFromList(
	messages: readonly SelectableMessage[],
	ordinal: number,
): { ok: true; role: SelectableMessageRole; text: string; ordinal: number; total: number } | { ok: false; message: string } {
	if (messages.length === 0) {
		return { ok: false, message: NO_MESSAGES_MESSAGE };
	}
	if (!Number.isSafeInteger(ordinal) || ordinal < 1) {
		return { ok: false, message: `Invalid message number ${ordinal}: expected a positive integer.` };
	}
	if (ordinal > messages.length) {
		return {
			ok: false,
			message: `Cannot copy message #${ordinal}: this session has only ${messages.length} ${messages.length === 1 ? "message" : "messages"} with text.`,
		};
	}
	const message = messages[messages.length - ordinal]!;
	return { ok: true, role: message.role, text: message.text, ordinal, total: messages.length };
}

export function selectMessage(
	entries: readonly unknown[],
	ordinal: number,
): { ok: true; role: SelectableMessageRole; text: string; ordinal: number; total: number } | { ok: false; message: string } {
	return selectMessageFromList(collectSelectableMessages(entries), ordinal);
}

export function previewMessageText(text: string, maxLength = PICKER_PREVIEW_LENGTH): string {
	const collapsed = text.replace(/\s+/g, " ").trim();
	const chars = Array.from(collapsed);
	const limit = Math.max(1, maxLength);
	if (chars.length <= limit) return collapsed;
	return `${chars.slice(0, limit - 1).join("").trimEnd()}…`;
}

export function buildPickerOptions(messages: readonly SelectableMessage[]): CopyRenderedMdPickerOption[] {
	const total = messages.length;
	return messages.map((message, index) => {
		const ordinal = total - index;
		const roleLabel = message.role === "assistant" ? "Assistant" : "User";
		return { label: `#${ordinal} ${roleLabel} · ${previewMessageText(message.text)}` };
	});
}

export function renderMarkdownToHtml(markdown: string): string {
	if (typeof Bun.markdown?.html !== "function") {
		throw new CommandError("This omp runtime does not provide Bun.markdown.html, so Markdown cannot be rendered to HTML.");
	}
	try {
		return Bun.markdown.html(markdown, { tables: true, strikethrough: true, tasklists: true });
	} catch (error) {
		throw new CommandError(`Failed to render Markdown to HTML: ${errorMessage(error)}`);
	}
}

export function buildCfHtml(htmlFragment: string): string {
	const prefix = '<html><head><meta charset="utf-8"></head><body><!--StartFragment-->';
	const suffix = "<!--EndFragment--></body></html>";
	const offsetWidth = 10;
	const padOffset = (value: number) => String(value).padStart(offsetWidth, "0");
	const emptyOffset = "0".repeat(offsetWidth);
	const template =
		`Version:0.9\r\nStartHTML:${emptyOffset}\r\nEndHTML:${emptyOffset}\r\nStartFragment:${emptyOffset}\r\nEndFragment:${emptyOffset}\r\n`;
	// CF_HTML offsets are UTF-8 byte positions; the fixed-width header stays the
	// same length while the zero placeholders are replaced with real offsets.
	const headerBytes = Buffer.byteLength(template, "utf8");
	const prefixBytes = Buffer.byteLength(prefix, "utf8");
	const fragmentBytes = Buffer.byteLength(htmlFragment, "utf8");
	const startFragment = headerBytes + prefixBytes;
	const endFragment = startFragment + fragmentBytes;
	const endHtml = endFragment + Buffer.byteLength(suffix, "utf8");
	const header =
		`Version:0.9\r\nStartHTML:${padOffset(headerBytes)}\r\nEndHTML:${padOffset(endHtml)}\r\nStartFragment:${padOffset(startFragment)}\r\nEndFragment:${padOffset(endFragment)}\r\n`;
	return header + prefix + htmlFragment + suffix;
}

function isWSL(): boolean {
	if (process.platform !== "linux") return false;
	if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true;
	try {
		return /microsoft|wsl/i.test(readFileSync("/proc/version", "utf8"));
	} catch {
		return false;
	}
}

export function resolvePowerShell(): string | undefined {
	const windows = process.platform === "win32";
	if (!windows && !isWSL()) return undefined;
	// Prefer whatever is on PATH, then fall back to the standard Windows install
	// locations (on WSL they appear under /mnt/c).
	for (const name of ["powershell.exe", "pwsh.exe"]) {
		const found = Bun.which(name);
		if (found) return found;
	}
	if (windows) {
		const systemRoot = process.env.SystemRoot || process.env.WINDIR;
		if (systemRoot) {
			const candidate = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
			if (existsSync(candidate)) return candidate;
		}
		return undefined;
	}
	for (const candidate of [
		"/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
		"/mnt/c/Program Files/PowerShell/7/pwsh.exe",
	]) {
		if (existsSync(candidate)) return candidate;
	}
	return undefined;
}

async function writeClipboardPayload(cfHtml: string, plainText: string): Promise<void> {
	const exe = resolvePowerShell();
	if (!exe) {
		if (process.platform !== "win32" && !isWSL()) {
			throw new CommandError(
				`Rich clipboard copy is not supported on this platform (${process.platform}). /copy-rendered-md currently requires Windows PowerShell via native Windows or WSL interop.`,
			);
		}
		throw new CommandError(
			"Windows PowerShell (powershell.exe or pwsh.exe) was not found on PATH or at the standard Windows/WSL install locations.",
		);
	}

	// Pass the payload as base64 UTF-8 JSON on stdin so quotes, newlines and
	// non-ASCII characters survive the WSL -> Windows process boundary intact.
	const payload = Buffer.from(JSON.stringify({ html: cfHtml, text: plainText }), "utf8").toString("base64");
	const encodedCommand = Buffer.from(CLIPBOARD_PS_SCRIPT, "utf16le").toString("base64");

	try {
		const proc = Bun.spawn(
			[exe, "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodedCommand],
			{
				stdin: new Blob([payload]),
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const stdoutPromise = new Response(proc.stdout).text().catch((error) => `[stdout read error: ${errorMessage(error)}]`);
		const stderrPromise = new Response(proc.stderr).text().catch((error) => `[stderr read error: ${errorMessage(error)}]`);

		let timedOut = false;
		const { promise: timeoutPromise, resolve: resolveTimeout } = Promise.withResolvers<null>();
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				proc.kill();
			} catch {
				// Process already exited.
			}
			resolveTimeout(null);
		}, POWERSHELL_TIMEOUT_MS);

		try {
			const exitCode = await Promise.race([proc.exited, timeoutPromise]);
			if (exitCode === null || timedOut) {
				throw new CommandError(`Windows PowerShell clipboard write timed out after ${POWERSHELL_TIMEOUT_MS / 1000} seconds.`);
			}
			const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
			if (exitCode !== 0) {
				const detail = stderr.trim() || stdout.trim() || "no error output";
				throw new CommandError(`Windows PowerShell clipboard write failed (exit ${exitCode}): ${detail}`);
			}
		} finally {
			clearTimeout(timer);
		}
	} catch (error) {
		if (error instanceof CommandError) throw error;
		throw new CommandError(`Windows PowerShell (${exe}) clipboard write error: ${errorMessage(error)}`);
	}
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function handleCopyRenderedMd(
	args: string,
	ctx: CopyRenderedMdContext,
	deps: CopyRenderedMdDependencies = {},
): Promise<void> {
	const notify = (message: string, level: NotifyLevel) => {
		try {
			ctx.ui.notify(message, level);
		} catch {
			// Command handlers must never throw.
		}
	};
	const writeClipboard = deps.writeClipboard ?? writeClipboardPayload;

	try {
		const parsed = parseReplyOrdinal(args);
		if (!parsed.ok) {
			notify(parsed.message, "error");
			return;
		}
		const messages = collectSelectableMessages(ctx.sessionManager.getBranch());
		if (messages.length === 0) {
			notify(NO_MESSAGES_MESSAGE, "error");
			return;
		}

		let selected: SelectedMessage;
		if (args.trim() === "" && ctx.mode === "tui") {
			const options = buildPickerOptions(messages);
			const selectedLabel = await ctx.ui.select(PICKER_TITLE, options, {
				initialIndex: messages.length - 1,
				helpText: PICKER_HELP_TEXT,
			});
			if (selectedLabel === undefined) return;
			const selectedIndex = options.findIndex(option => option.label === selectedLabel);
			if (selectedIndex < 0) {
				notify("Could not match the selected message; nothing was copied.", "error");
				return;
			}
			selected = { ...messages[selectedIndex]!, ordinal: messages.length - selectedIndex, total: messages.length };
		} else {
			const selection = selectMessageFromList(messages, parsed.ordinal);
			if (!selection.ok) {
				notify(selection.message, "error");
				return;
			}
			selected = selection;
		}

		const fragment = renderMarkdownToHtml(selected.text);
		const cfHtml = buildCfHtml(fragment);
		await writeClipboard(cfHtml, selected.text);

		const roleLabel = selected.role === "assistant" ? "Assistant" : "User";
		notify(
			`Copied ${roleLabel} message #${selected.ordinal} of ${selected.total} as rich HTML for Teams with plain Markdown fallback (${formatBytes(Buffer.byteLength(fragment, "utf8"))} HTML, ${formatBytes(Buffer.byteLength(selected.text, "utf8"))} Markdown).`,
			"info",
		);
	} catch (error) {
		const message =
			error instanceof CommandError ? error.message : `Failed to copy rendered Markdown: ${errorMessage(error)}`;
		notify(message, "error");
	}
}

export default function copyRenderedMdExtension(pi: ExtensionAPI): void {
	pi.registerCommand("copy-rendered-md", {
		description:
			"Copy a message as rich HTML for Microsoft Teams with plain Markdown fallback (omit N to pick in TUI; N: 1 = latest).",
		handler: handleCopyRenderedMd,
	});
}
