// Slash command `/copy-rendered-md [N]`: copy an assistant reply to the Windows
// clipboard as rich HTML (for Microsoft Teams) with the original Markdown as
// the plain-text fallback. WSL2 and native Windows are supported through
// Windows PowerShell; omp's extension API only offers plain-text clipboard
// writes, and native Linux/macOS rich clipboard tools are not reliable here.

import { existsSync, readFileSync } from "node:fs";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

type NotifyLevel = "info" | "warning" | "error";

export interface CopyRenderedMdContext {
	sessionManager: { getBranch(): readonly unknown[] };
	ui: { notify(message: string, level?: NotifyLevel): void };
}

class CommandError extends Error {}

const USAGE = "Usage: /copy-rendered-md [N] where N is a positive integer (1 = latest assistant reply).";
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

export function extractAssistantReply(message: unknown): string {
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

export function collectAssistantReplies(entries: readonly unknown[]): string[] {
	const replies: string[] = [];
	for (const entry of entries) {
		if (!entry || typeof entry !== "object") continue;
		if (!("type" in entry) || entry.type !== "message") continue;
		if (!("message" in entry) || !entry.message || typeof entry.message !== "object") continue;
		const message = entry.message;
		if (!("role" in message) || message.role !== "assistant") continue;
		const text = extractAssistantReply(message);
		if (text) replies.push(text);
	}
	return replies;
}

export function selectAssistantReply(
	entries: readonly unknown[],
	ordinal: number,
): { ok: true; text: string; ordinal: number; total: number } | { ok: false; message: string } {
	const replies = collectAssistantReplies(entries);
	if (replies.length === 0) {
		return { ok: false, message: "No assistant replies with text found in this session." };
	}
	if (ordinal > replies.length) {
		return {
			ok: false,
			message: `Cannot copy assistant reply #${ordinal}: this session has only ${replies.length} assistant ${replies.length === 1 ? "reply" : "replies"} with text.`,
		};
	}
	return { ok: true, text: replies[replies.length - ordinal], ordinal, total: replies.length };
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

export async function handleCopyRenderedMd(args: string, ctx: CopyRenderedMdContext): Promise<void> {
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
		const selection = selectAssistantReply(ctx.sessionManager.getBranch(), parsed.ordinal);
		if (!selection.ok) {
			notify(selection.message, "error");
			return;
		}
		const fragment = renderMarkdownToHtml(selection.text);
		const cfHtml = buildCfHtml(fragment);
		await writeClipboardPayload(cfHtml, selection.text);

		const which =
			selection.total === 1
				? "the latest assistant reply"
				: selection.ordinal === 1
					? `assistant reply #1 of ${selection.total} (most recent)`
					: `assistant reply #${selection.ordinal} of ${selection.total}`;
		notify(
			`Copied ${which} as rich HTML for Teams with plain Markdown fallback (${formatBytes(Buffer.byteLength(fragment, "utf8"))} HTML, ${formatBytes(Buffer.byteLength(selection.text, "utf8"))} Markdown).`,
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
		description: "Copy an assistant reply as rich HTML for Microsoft Teams with plain Markdown fallback (optional N: 1 = latest).",
		handler: handleCopyRenderedMd,
	});
}
