// Slash command `/copy-rendered-md [N]`: copy a user or assistant message to
// the Windows clipboard as rich HTML (for Microsoft Teams) with the original
// Markdown as the plain-text fallback. With no argument in the TUI, mount a
// vendored copy of omp's built-in full-screen `/copy` picker and copy the
// picked message or block as rendered HTML. WSL2 and native Windows are
// supported through Windows PowerShell; omp's extension API only offers
// plain-text clipboard writes, and native Linux/macOS rich clipboard tools are
// not reliable here.

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { jsx, type JSXNode } from "@oh-my-pi/pi-tui";
import { isWSL, resolvePowerShell } from "./platform";
import { CopySelector } from "./vendor/copy-selector";
import type { PickerKeybindings } from "./vendor/keys";
import { openTarget } from "./vendor/open-target";
import { isTranscriptEntry, transcriptEntryMessage } from "./vendor/transcript";
import type { CopyPickSource } from "./vendor/types";

export { resolvePowerShell } from "./platform";
export type { CopyBlock, CopyPickSource } from "./vendor/types";

type NotifyLevel = "info" | "warning" | "error";
export type CopyRenderedMdMode = "tui" | "rpc" | "json" | "print";

export interface CopyRenderedMdCustomUi {
	size(): { readonly columns: number; readonly rows: number };
}

export interface CopyRenderedMdCustomOptions {
	overlay?: boolean;
	fullscreen?: boolean;
	mouse?: "off" | "click" | "drag" | "any";
}

export type CopyRenderedMdCustomFactory<T> = (
	ui: CopyRenderedMdCustomUi,
	theme: unknown,
	keybindings: unknown,
	done: (result: T) => void,
) => JSXNode;

export interface CopyRenderedMdContext {
	mode: CopyRenderedMdMode;
	sessionManager: { getBranch(): readonly unknown[] };
	ui: {
		notify(message: string, level?: NotifyLevel): void;
		custom<T>(factory: CopyRenderedMdCustomFactory<T>, options?: CopyRenderedMdCustomOptions): Promise<T>;
	};
}

export interface CopyRenderedMdDependencies {
	writeClipboard?: (cfHtml: string, plainText: string) => Promise<void>;
	openTarget?: (target: string) => void | Promise<void>;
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

export interface CopyRenderedMdPickResult {
	content: string;
	label: string;
	source: CopyPickSource;
}

class CommandError extends Error {}

const USAGE =
	"Usage: /copy-rendered-md [N] where N is a positive integer (1 = latest message with text); omit N in TUI mode to pick interactively.";
const NO_MESSAGES_MESSAGE = "No messages with text found in this session.";
export const PICKER_TITLE = "Copy rendered Markdown";
export const PICKER_ACTION_LABEL = "copy HTML";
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

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function safeFence(content: string): string {
	let longest = 0;
	for (const match of content.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
	return "`".repeat(Math.max(3, longest + 1));
}

/** Wrap `content` in a Markdown fenced code block with a fence longer than any backtick run inside. */
export function fencedCodeBlock(content: string, language?: string): string {
	const info =
		(language ?? "")
			.trim()
			.split(/\s+/)[0]
			?.replace(/[`\r\n]/g, "") ?? "";
	const fence = safeFence(content);
	const body = content.endsWith("\n") ? content : `${content}\n`;
	return `${fence}${info}\n${body}${fence}`;
}

function linkDisplay(label: string, href: string): string {
	const prefix = "link · ";
	if (label.startsWith(prefix)) return label.slice(prefix.length).trim() || href;
	return label.length > 0 && label !== "link" ? label : href;
}

function blockquoteMarkdown(content: string): string {
	return content
		.split("\n")
		.map(line => `> ${line}`)
		.join("\n");
}

/**
 * Render a picked message or block as an HTML fragment for Teams. Prose is
 * rendered as Markdown; code, commands, and tool output become fenced code
 * blocks; quotes become blockquotes; link blocks become escaped anchors.
 */
export function renderPickedContentToHtml(content: string, label: string, source: CopyPickSource): string {
	const block = source.block;
	if (block?.href) {
		const display = linkDisplay(label, block.href);
		return renderMarkdownToHtml(`<a href="${escapeHtml(block.href)}">${escapeHtml(display)}</a>`);
	}
	if (block?.kind === "quote") return renderMarkdownToHtml(blockquoteMarkdown(content));
	if (block) return renderMarkdownToHtml(fencedCodeBlock(content, block.language));

	const role = transcriptEntryMessage(source.entry)?.role;
	if (label === "turn content" || role === "toolResult") return renderMarkdownToHtml(fencedCodeBlock(content));
	if (role === "bashExecution") return renderMarkdownToHtml(fencedCodeBlock(content, "bash"));
	if (role === "pythonExecution") return renderMarkdownToHtml(fencedCodeBlock(content, "python"));
	if (
		role === "user" ||
		role === "assistant" ||
		role === "custom" ||
		role === "hookMessage" ||
		role === "compactionSummary" ||
		role === "branchSummary"
	) {
		return renderMarkdownToHtml(content);
	}
	return renderMarkdownToHtml(fencedCodeBlock(content));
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

function asPickerKeybindings(value: unknown): PickerKeybindings | undefined {
	if (!value || typeof value !== "object") return undefined;
	const candidate = value as Partial<PickerKeybindings>;
	if (
		typeof candidate.keysFor !== "function" ||
		typeof candidate.matches !== "function" ||
		typeof candidate.matchesId !== "function"
	) {
		return undefined;
	}
	return candidate as PickerKeybindings;
}

type NotifyFn = (message: string, level: NotifyLevel) => void;

function openPickedLink(
	href: string,
	label: string,
	deps: CopyRenderedMdDependencies,
	notify: NotifyFn,
): void {
	const open = deps.openTarget ?? openTarget;
	try {
		const pending = open(href);
		if (pending && typeof (pending as PromiseLike<void>).then === "function") {
			void Promise.resolve(pending).then(
				() => notify(`Opening ${label}: ${href}`, "info"),
				(error: unknown) => notify(`Failed to open ${label}: ${errorMessage(error)}`, "error"),
			);
		} else {
			notify(`Opening ${label}: ${href}`, "info");
		}
	} catch (error) {
		notify(`Failed to open ${label}: ${errorMessage(error)}`, "error");
	}
}

/** Render, build CF_HTML, and write one picked message/block to the clipboard. */
export async function copyPickResult(
	pick: CopyRenderedMdPickResult,
	deps: CopyRenderedMdDependencies = {},
	notify: NotifyFn = () => {},
): Promise<void> {
	if (!pick.content.trim()) {
		notify("Nothing to copy in that item.", "warning");
		return;
	}
	const fragment = renderPickedContentToHtml(pick.content, pick.label, pick.source);
	const cfHtml = buildCfHtml(fragment);
	const writeClipboard = deps.writeClipboard ?? writeClipboardPayload;
	await writeClipboard(cfHtml, pick.content);
	notify(
		`Copied ${pick.label} as rich HTML for Teams with plain Markdown fallback (${formatBytes(Buffer.byteLength(fragment, "utf8"))} HTML, ${formatBytes(Buffer.byteLength(pick.content, "utf8"))} Markdown).`,
		"info",
	);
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

	try {
		const parsed = parseReplyOrdinal(args);
		if (!parsed.ok) {
			notify(parsed.message, "error");
			return;
		}
		if (args.trim() === "" && ctx.mode === "tui") {
			const entries = ctx.sessionManager.getBranch().filter(isTranscriptEntry);
			if (entries.length === 0) {
				notify(NO_MESSAGES_MESSAGE, "error");
				return;
			}
			const result = await ctx.ui.custom<CopyRenderedMdPickResult | undefined>(
				(ui, _theme, keybindings, done) =>
					jsx(CopySelector, {
						entries,
						terminalRows: () => ui.size().rows,
						title: PICKER_TITLE,
						actionLabel: PICKER_ACTION_LABEL,
						keybindings: asPickerKeybindings(keybindings),
						onPick: (content: string, label: string, source: CopyPickSource) => done({ content, label, source }),
						onOpen: (href: string, label: string) => {
							done(undefined);
							openPickedLink(href, label, deps, notify);
						},
						onCancel: () => done(undefined),
					}),
				{ overlay: true, fullscreen: true, mouse: "any" },
			);
			if (result === undefined) return;
			await copyPickResult(result, deps, notify);
			return;
		}

		const messages = collectSelectableMessages(ctx.sessionManager.getBranch());
		if (messages.length === 0) {
			notify(NO_MESSAGES_MESSAGE, "error");
			return;
		}
		const selection = selectMessageFromList(messages, parsed.ordinal);
		if (!selection.ok) {
			notify(selection.message, "error");
			return;
		}

		const fragment = renderMarkdownToHtml(selection.text);
		const cfHtml = buildCfHtml(fragment);
		const writeClipboard = deps.writeClipboard ?? writeClipboardPayload;
		await writeClipboard(cfHtml, selection.text);

		const roleLabel = selection.role === "assistant" ? "Assistant" : "User";
		notify(
			`Copied ${roleLabel} message #${selection.ordinal} of ${selection.total} as rich HTML for Teams with plain Markdown fallback (${formatBytes(Buffer.byteLength(fragment, "utf8"))} HTML, ${formatBytes(Buffer.byteLength(selection.text, "utf8"))} Markdown).`,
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
