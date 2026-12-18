import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { isUiNode, type KeyEvent, type UiNode } from "@oh-my-pi/pi-tui";
import copyRenderedMdExtension, {
	buildCfHtml,
	collectSelectableMessages,
	copyPickResult,
	extractMessageText,
	fencedCodeBlock,
	handleCopyRenderedMd,
	parseReplyOrdinal,
	PICKER_ACTION_LABEL,
	PICKER_TITLE,
	renderMarkdownToHtml,
	renderPickedContentToHtml,
	selectMessage,
	type CopyRenderedMdContext,
	type CopyRenderedMdCustomFactory,
	type CopyRenderedMdCustomOptions,
	type CopyRenderedMdDependencies,
	type CopyRenderedMdMode,
	type CopyRenderedMdPickResult,
} from "../src/index";
import { buildOpenCommand, cmdStartCommand, powershellStartProcessCommand } from "../src/vendor/open-target";
import { isTranscriptEntry, transcriptEntryMessage } from "../src/vendor/transcript";
import { TurnViews } from "../src/vendor/turn-views";
import type { CopyBlock, CopyLookTerm, CopyPickSource, TranscriptEntryLike, TranscriptMessage } from "../src/vendor/types";

const originalSpawn = Bun.spawn;

beforeEach(() => {
	// No test may fall through to the real Windows clipboard or browser.
	Bun.spawn = (() => {
		throw new Error("Bun.spawn must not be called in tests");
	}) as unknown as typeof Bun.spawn;
});

afterEach(() => {
	Bun.spawn = originalSpawn;
});

interface Notification {
	message: string;
	level?: string;
}

interface CustomCall {
	factory: CopyRenderedMdCustomFactory<unknown>;
	options?: CopyRenderedMdCustomOptions;
}

interface ContextOptions {
	mode?: CopyRenderedMdMode;
	custom?: <T>(
		factory: CopyRenderedMdCustomFactory<T>,
		options?: CopyRenderedMdCustomOptions,
	) => Promise<T>;
	throwOnNotify?: boolean;
}

function makeContext(entries: readonly unknown[], options: ContextOptions = {}) {
	const notifications: Notification[] = [];
	const customCalls: CustomCall[] = [];
	const ctx: CopyRenderedMdContext = {
		mode: options.mode ?? "tui",
		sessionManager: {
			getBranch: () => entries,
		},
		ui: {
			notify(message, level) {
				notifications.push({ message, level });
				if (options.throwOnNotify) throw new Error("notify failed");
			},
			async custom<T>(factory: CopyRenderedMdCustomFactory<T>, customOptions?: CopyRenderedMdCustomOptions) {
				customCalls.push({
					factory: factory as unknown as CopyRenderedMdCustomFactory<unknown>,
					options: customOptions,
				});
				if (options.custom) return options.custom(factory, customOptions);
				return undefined as T;
			},
		},
	};
	return { ctx, notifications, customCalls };
}

function makeClipboard(): {
	calls: { cfHtml: string; plainText: string }[];
	deps: CopyRenderedMdDependencies;
} {
	const calls: { cfHtml: string; plainText: string }[] = [];
	return {
		calls,
		deps: {
			async writeClipboard(cfHtml, plainText) {
				calls.push({ cfHtml, plainText });
			},
		},
	};
}

function messageEntry(
	id: string,
	role: string,
	content: unknown,
	extra: Record<string, unknown> = {},
): TranscriptEntryLike {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2026-12-18T10:00:00.000Z",
		message: { role, content, ...extra },
	} as unknown as TranscriptEntryLike;
}

function assistantEntry(id: string, text: string): TranscriptEntryLike {
	return messageEntry(id, "assistant", [{ type: "text", text }]);
}

function blockSource(entry: TranscriptEntryLike, block: Partial<CopyBlock> & { content: string }): CopyPickSource {
	return {
		entry,
		block: {
			label: "code",
			entry,
			...block,
		},
	};
}

function keyPress(id: string, kind: KeyEvent["kind"] = "press"): KeyEvent {
	return { id, kind, raw: id };
}

interface PickerProps {
	readonly title?: string;
	readonly items?: readonly { readonly id: string; readonly label: string }[];
	readonly selected?: string | null;
	readonly term?: CopyLookTerm;
	readonly actions?: readonly {
		readonly id: string;
		readonly label: string;
		readonly keys?: readonly string[];
		readonly primary?: boolean;
		readonly end?: boolean;
	}[];
}

/** Read the resolved props of the picker node the extension factory built. */
function pickerProps(node: UiNode): PickerProps {
	return node.props() as PickerProps;
}

/** Plain text of a text-bearing pi-tui node tree. */
function uiNodeText(node: UiNode): string {
	const props = node.props() as { text?: string; spans?: readonly { t: string }[] };
	if (typeof props.text === "string") return props.text;
	if (Array.isArray(props.spans)) return props.spans.map(span => span.t).join("");
	return node.children().map(uiNodeText).join("\n");
}

function makePickerDriver(
	entries: readonly unknown[],
	options: { rows?: number; keybindings?: unknown; deps?: CopyRenderedMdDependencies } = {},
) {
	const clipboard = makeClipboard();
	const opened: string[] = [];
	const deps: CopyRenderedMdDependencies = {
		...clipboard.deps,
		openTarget: target => {
			opened.push(target);
		},
		...options.deps,
	};
	let pickerNode: UiNode | undefined;
	let capturedOptions: CopyRenderedMdCustomOptions | undefined;
	let sizeCalls = 0;
	let doneCalled = false;
	const { ctx, notifications, customCalls } = makeContext(entries, {
		mode: "tui",
		custom: async <T>(factory: CopyRenderedMdCustomFactory<T>, customOptions?: CopyRenderedMdCustomOptions) => {
			capturedOptions = customOptions;
			const { promise, resolve } = Promise.withResolvers<T>();
			const node = factory(
				{
					size: () => {
						sizeCalls++;
						return { columns: 100, rows: options.rows ?? 24 };
					},
				},
				undefined,
				options.keybindings,
				value => {
					doneCalled = true;
					resolve(value);
				},
			);
			if (!isUiNode(node)) throw new Error("CopySelector factory did not return a node");
			pickerNode = node;
			return promise;
		},
	});
	return {
		ctx,
		notifications,
		customCalls,
		clipboard,
		opened,
		deps,
		get pickerNode() {
			return pickerNode;
		},
		get capturedOptions() {
			return capturedOptions;
		},
		get sizeCalls() {
			return sizeCalls;
		},
		get doneCalled() {
			return doneCalled;
		},
		run() {
			return handleCopyRenderedMd("", ctx, deps);
		},
		press(...keys: KeyEvent[]) {
			for (const key of keys) pickerNode?.handlers.onKey?.(key);
		},
	};
}

describe("parseReplyOrdinal", () => {
	test("defaults empty and whitespace-only arguments to the latest message", () => {
		expect(parseReplyOrdinal("")).toEqual({ ok: true, ordinal: 1 });
		expect(parseReplyOrdinal("   ")).toEqual({ ok: true, ordinal: 1 });
	});

	test("accepts positive integers with optional surrounding whitespace", () => {
		expect(parseReplyOrdinal("1")).toEqual({ ok: true, ordinal: 1 });
		expect(parseReplyOrdinal("12")).toEqual({ ok: true, ordinal: 12 });
		expect(parseReplyOrdinal(" 2 ")).toEqual({ ok: true, ordinal: 2 });
	});

	test("rejects zero, negative, non-numeric, and unsafe integers", () => {
		for (const args of ["0", "-1", "abc", "1.5", "2x", "99999999999999999999"]) {
			const result = parseReplyOrdinal(args);
			expect(result.ok).toBe(false);
			if (!result.ok) {
				expect(result.message).toContain("Invalid argument");
				expect(result.message).toContain("Usage: /copy-rendered-md [N]");
			}
		}
	});
});

describe("extractMessageText", () => {
	test("trims string content for user and assistant messages", () => {
		expect(extractMessageText({ role: "user", content: "  hello  " })).toBe("hello");
		expect(extractMessageText({ role: "assistant", content: "  reply  " })).toBe("reply");
	});

	test("joins multiple assistant text blocks and ignores non-text content", () => {
		const message = {
			role: "assistant",
			content: [
				{ type: "text", text: "first" },
				{ type: "thinking", thinking: "hidden reasoning" },
				{ type: "toolCall", id: "call-1", name: "bash", arguments: {} },
				{ type: "image", data: "...", mimeType: "image/png" },
				{ type: "text", text: "second" },
				{ type: "text", text: "   " },
				{ type: "text", text: "third" },
			],
		};
		expect(extractMessageText(message)).toBe("first\n\nsecond\n\nthird");
	});

	test("joins user text blocks and ignores image blocks", () => {
		const message = {
			role: "user",
			content: [
				{ type: "text", text: "question part one" },
				{ type: "image", data: "...", mimeType: "image/png" },
				{ type: "text", text: "question part two" },
			],
		};
		expect(extractMessageText(message)).toBe("question part one\n\nquestion part two");
	});

	test("ignores thinking/toolCall/image blocks and empty text messages", () => {
		expect(
			extractMessageText({
				content: [
					{ type: "thinking", thinking: "only thinking" },
					{ type: "toolCall", id: "call-1", name: "read", arguments: {} },
					{ type: "image", data: "abc" },
					{ type: "text", text: "  \n\t " },
				],
			}),
		).toBe("");
	});

	test("returns empty string for missing or malformed messages", () => {
		expect(extractMessageText(null)).toBe("");
		expect(extractMessageText("just text")).toBe("");
		expect(extractMessageText({})).toBe("");
		expect(extractMessageText({ content: 42 })).toBe("");
	});
});

describe("collectSelectableMessages", () => {
	test("collects user and assistant text messages in chronological order", () => {
		const entries = [
			{ type: "message", message: { role: "user", content: "question one" } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "answer one" }] } },
			{ type: "custom", data: "ignored" },
			{ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "hidden" }] } },
			{ type: "message", message: { role: "toolResult", content: [{ type: "text", text: "tool output" }] } },
			{ type: "message", message: { role: "user", content: [{ type: "text", text: "question two" }] } },
			{ type: "message", message: { role: "user", content: "   " } },
			{ type: "message", message: { role: "assistant", content: "answer two" } },
			null,
			{ type: "message" },
		];
		expect(collectSelectableMessages(entries)).toEqual([
			{ role: "user", text: "question one" },
			{ role: "assistant", text: "answer one" },
			{ role: "user", text: "question two" },
			{ role: "assistant", text: "answer two" },
		]);
	});

	test("returns an empty list for an empty branch", () => {
		expect(collectSelectableMessages([])).toEqual([]);
	});
});

describe("selectMessage", () => {
	const entries = [
		{ type: "message", message: { role: "user", content: "first user" } },
		{ type: "message", message: { role: "assistant", content: "second assistant" } },
		{ type: "message", message: { role: "user", content: "third user" } },
		{ type: "message", message: { role: "assistant", content: "fourth assistant" } },
	];

	test("selects user and assistant messages by newest-first ordinal", () => {
		expect(selectMessage(entries, 1)).toEqual({
			ok: true,
			role: "assistant",
			text: "fourth assistant",
			ordinal: 1,
			total: 4,
		});
		expect(selectMessage(entries, 2)).toEqual({
			ok: true,
			role: "user",
			text: "third user",
			ordinal: 2,
			total: 4,
		});
		expect(selectMessage(entries, 4)).toEqual({
			ok: true,
			role: "user",
			text: "first user",
			ordinal: 4,
			total: 4,
		});
	});

	test("ignores non-text messages when counting ordinals", () => {
		const withNoise = [
			...entries.slice(0, 2),
			{ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "hidden" }] } },
			...entries.slice(2),
		];
		expect(selectMessage(withNoise, 1)).toEqual({
			ok: true,
			role: "assistant",
			text: "fourth assistant",
			ordinal: 1,
			total: 4,
		});
	});

	test("reports an empty branch", () => {
		expect(selectMessage([], 1)).toEqual({
			ok: false,
			message: "No messages with text found in this session.",
		});
	});

	test("reports out-of-range ordinals with singular and plural counts", () => {
		const tooHigh = selectMessage(entries, 5);
		expect(tooHigh.ok).toBe(false);
		if (!tooHigh.ok) {
			expect(tooHigh.message).toContain("Cannot copy message #5");
			expect(tooHigh.message).toContain("only 4 messages with text");
		}

		const single = selectMessage([entries[0]], 2);
		expect(single.ok).toBe(false);
		if (!single.ok) {
			expect(single.message).toContain("Cannot copy message #2");
			expect(single.message).toContain("only 1 message with text");
		}
	});
});

describe("renderMarkdownToHtml", () => {
	test("renders headings, emphasis, links, inline code, and fenced code", () => {
		const html = renderMarkdownToHtml(
			[
				"# Heading",
				"",
				"**bold** *italic* ~~strike~~ [link](https://example.com) `inline`",
				"",
				"```js",
				"const x = 1;",
				"```",
			].join("\n"),
		);
		expect(html).toContain("<h1>Heading</h1>");
		expect(html).toContain("<strong>bold</strong>");
		expect(html).toContain("<em>italic</em>");
		expect(html).toContain("<del>strike</del>");
		expect(html).toContain('<a href="https://example.com">link</a>');
		expect(html).toContain("<code>inline</code>");
		expect(html).toContain('<pre><code class="language-js">const x = 1;\n</code></pre>');
	});

	test("renders lists, blockquotes, GFM tables, and task lists", () => {
		const html = renderMarkdownToHtml(
			[
				"- one",
				"- two",
				"",
				"1. first",
				"2. second",
				"",
				"> quote",
				"",
				"| A | B |",
				"| - | - |",
				"| 1 | 2 |",
				"",
				"- [x] done",
				"- [ ] todo",
			].join("\n"),
		);
		expect(html).toContain("<ul>\n<li>one</li>\n<li>two</li>\n</ul>");
		expect(html).toContain("<ol>\n<li>first</li>\n<li>second</li>\n</ol>");
		expect(html).toContain("<blockquote>\n<p>quote</p>\n</blockquote>");
		expect(html).toContain("<table>");
		expect(html).toContain("<th>A</th><th>B</th>");
		expect(html).toContain("<td>1</td><td>2</td>");
		expect(html).toContain('class="task-list-item-checkbox" disabled checked>done');
		expect(html).toContain('class="task-list-item-checkbox" disabled>todo');
	});
});

describe("renderPickedContentToHtml", () => {
	test("renders a whole prose message as Markdown", () => {
		const entry = assistantEntry("a1", "Hello **world** 世界 👋");
		const html = renderPickedContentToHtml("Hello **world** 世界 👋", "assistant message", { entry });
		expect(html).toContain("<p>Hello <strong>world</strong> 世界 👋</p>");
	});

	test("renders fenced code blocks with and without a language", () => {
		const entry = assistantEntry("a1", "code");
		const withLang = renderPickedContentToHtml(
			"const x = 1;",
			"js code",
			blockSource(entry, { label: "js code", content: "const x = 1;", kind: "code", language: "js" }),
		);
		expect(withLang).toContain('<pre><code class="language-js">const x = 1;\n</code></pre>');

		const withoutLang = renderPickedContentToHtml(
			"plain text",
			"code",
			blockSource(entry, { label: "code", content: "plain text", kind: "code" }),
		);
		expect(withoutLang).toContain("<pre><code>plain text\n</code></pre>");
	});

	test("uses a fence longer than backtick runs inside the content", () => {
		const content = "before\n```js\nconst x = 1;\n```\nafter";
		const entry = assistantEntry("a1", "nested");
		const html = renderPickedContentToHtml(
			content,
			"md code",
			blockSource(entry, { label: "md code", content, kind: "code", language: "md" }),
		);
		expect(html).toContain('<pre><code class="language-md">');
		expect(html).toContain("```js");
		expect(html).toContain("const x = 1;");
		expect(fencedCodeBlock(content, "md").startsWith("````md\n")).toBe(true);
	});

	test("renders command blocks as fenced code with their language", () => {
		const entry = assistantEntry("a1", "running");
		const html = renderPickedContentToHtml(
			"echo hi",
			"bash command",
			blockSource(entry, {
				label: "bash command",
				content: "echo hi",
				kind: "command",
				language: "bash",
			}),
		);
		expect(html).toContain('<pre><code class="language-bash">echo hi\n</code></pre>');
	});

	test("renders quotes as blockquotes", () => {
		const entry = assistantEntry("a1", "> first\n> second");
		const html = renderPickedContentToHtml(
			"first\nsecond",
			"quote",
			blockSource(entry, { label: "quote", content: "first\nsecond", kind: "quote" }),
		);
		expect(html).toContain("<blockquote>\n<p>first\nsecond</p>\n</blockquote>");
	});

	test("renders link blocks as escaped anchors", () => {
		const entry = assistantEntry("a1", "[Docs <guide>](https://example.com/?a=1&b=2)");
		const href = "https://example.com/?a=1&b=2";
		const html = renderPickedContentToHtml(
			href,
			"link · Docs <guide>",
			blockSource(entry, { label: "link · Docs <guide>", content: href, href, kind: undefined }),
		);
		expect(html).toContain('href="https://example.com/?a=1&amp;b=2"');
		expect(html).toContain("Docs &lt;guide&gt;");
	});

	test("renders tool output blocks without a kind as fenced code", () => {
		const entry = messageEntry("t1", "toolResult", [{ type: "text", text: "out1\nout2" }], {
			toolName: "bash",
		});
		const html = renderPickedContentToHtml(
			"out1\nout2",
			"bash result",
			blockSource(entry, { label: "bash result", content: "out1\nout2" }),
		);
		expect(html).toContain("<pre><code>out1\nout2\n</code></pre>");
	});

	test("renders whole bash and python executions with their languages", () => {
		const bash = messageEntry("b1", "bashExecution", undefined, { command: "ls", output: "a\nb" });
		const bashHtml = renderPickedContentToHtml("ls\na\nb", "bash execution", { entry: bash });
		expect(bashHtml).toContain('<pre><code class="language-bash">ls\na\nb\n</code></pre>');

		const python = messageEntry("p1", "pythonExecution", undefined, { code: "print(1)", output: "1" });
		const pythonHtml = renderPickedContentToHtml("print(1)\n1", "eval execution", { entry: python });
		expect(pythonHtml).toContain('<pre><code class="language-python">print(1)\n1\n</code></pre>');
	});

	test("renders whole tool results and prose-less turn content as code blocks", () => {
		const toolResult = messageEntry("t1", "toolResult", [{ type: "text", text: "tool out" }], {
			toolName: "read",
		});
		expect(renderPickedContentToHtml("tool out", "read result", { entry: toolResult })).toContain(
			"<pre><code>tool out\n</code></pre>",
		);

		const assistantToolTurn = messageEntry("a1", "assistant", [
			{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "echo hi" } },
		]);
		expect(renderPickedContentToHtml("echo hi\nhi", "turn content", { entry: assistantToolTurn })).toContain(
			"<pre><code>echo hi\nhi\n</code></pre>",
		);
	});

	test("renders summaries and custom prose messages as Markdown", () => {
		const summary = messageEntry("s1", "compactionSummary", undefined, { summary: "**Summary**" });
		expect(renderPickedContentToHtml("**Summary**", "summary", { entry: summary })).toContain(
			"<p><strong>Summary</strong></p>",
		);

		const custom = messageEntry("c1", "custom", "Custom **note**");
		expect(renderPickedContentToHtml("Custom **note**", "message", { entry: custom })).toContain(
			"<p>Custom <strong>note</strong></p>",
		);
	});
});

describe("copyPickResult", () => {
	test("writes rendered HTML with the picked content as plain fallback and reports sizes", async () => {
		const entry = assistantEntry("a1", "```bash\necho 你好 👋\n```");
		const content = "echo 你好 👋";
		const clipboard = makeClipboard();
		const notes: Notification[] = [];
		await copyPickResult(
			{
				content,
				label: "bash command",
				source: blockSource(entry, {
					label: "bash command",
					content,
					kind: "command",
					language: "bash",
				}),
			},
			clipboard.deps,
			(message, level) => notes.push({ message, level }),
		);

		expect(clipboard.calls).toHaveLength(1);
		expect(clipboard.calls[0]?.plainText).toBe(content);
		expect(clipboard.calls[0]?.cfHtml).toContain('<pre><code class="language-bash">echo 你好 👋\n</code></pre>');
		expect(notes).toHaveLength(1);
		expect(notes[0]?.level).toBe("info");
		expect(notes[0]?.message).toContain("Copied bash command as rich HTML for Teams with plain Markdown fallback (");
		expect(notes[0]?.message).toContain("HTML,");
		expect(notes[0]?.message).toContain("Markdown)");
	});

	test("does not copy empty content", async () => {
		const entry = assistantEntry("a1", "");
		const clipboard = makeClipboard();
		const notes: Notification[] = [];
		await copyPickResult(
			{ content: "   ", label: "assistant message", source: { entry } },
			clipboard.deps,
			(message, level) => notes.push({ message, level }),
		);
		expect(clipboard.calls).toHaveLength(0);
		expect(notes).toEqual([{ message: "Nothing to copy in that item.", level: "warning" }]);
	});
});

function parseCfHtml(cfHtml: string) {
	const headerMatch =
		/^(Version:0\.9\r\nStartHTML:(\d{10})\r\nEndHTML:(\d{10})\r\nStartFragment:(\d{10})\r\nEndFragment:(\d{10})\r\n)/.exec(
			cfHtml,
		);
	expect(headerMatch).not.toBeNull();
	if (!headerMatch) throw new Error("missing CF_HTML header");
	return {
		header: headerMatch[1],
		startHtml: Number(headerMatch[2]),
		endHtml: Number(headerMatch[3]),
		startFragment: Number(headerMatch[4]),
		endFragment: Number(headerMatch[5]),
	};
}

describe("buildCfHtml", () => {
	const prefix = '<html><head><meta charset="utf-8"></head><body><!--StartFragment-->';
	const suffix = "<!--EndFragment--></body></html>";

	test("builds byte-accurate offsets for ASCII HTML", () => {
		const fragment = "<p>Hello Teams</p>";
		const cfHtml = buildCfHtml(fragment);
		const { header, startHtml, endHtml, startFragment, endFragment } = parseCfHtml(cfHtml);
		const bytes = Buffer.from(cfHtml, "utf8");

		expect(startHtml).toBe(Buffer.byteLength(header, "utf8"));
		expect(startFragment).toBe(startHtml + Buffer.byteLength(prefix, "utf8"));
		expect(endFragment - startFragment).toBe(Buffer.byteLength(fragment, "utf8"));
		expect(endHtml).toBe(endFragment + Buffer.byteLength(suffix, "utf8"));
		expect(endHtml).toBe(bytes.length);
		expect(bytes.subarray(0, startHtml).toString("utf8")).toBe(header);
		expect(bytes.subarray(startHtml, startFragment).toString("utf8")).toBe(prefix);
		expect(bytes.subarray(startFragment, endFragment).toString("utf8")).toBe(fragment);
		expect(bytes.subarray(endFragment, endHtml).toString("utf8")).toBe(suffix);
	});

	test("uses UTF-8 byte offsets for emoji and CJK content", () => {
		const fragment = "<p>Hello 世界 👋🌍</p>";
		const cfHtml = buildCfHtml(fragment);
		const { header, startHtml, endHtml, startFragment, endFragment } = parseCfHtml(cfHtml);
		const bytes = Buffer.from(cfHtml, "utf8");

		expect(startHtml).toBe(Buffer.byteLength(header, "utf8"));
		expect(startFragment).toBe(startHtml + Buffer.byteLength(prefix, "utf8"));
		expect(endFragment - startFragment).toBe(Buffer.byteLength(fragment, "utf8"));
		expect(endFragment - startFragment).toBeGreaterThan(fragment.length);
		expect(endHtml).toBe(endFragment + Buffer.byteLength(suffix, "utf8"));
		expect(endHtml).toBe(bytes.length);
		expect(bytes.subarray(startHtml, startFragment).toString("utf8")).toBe(prefix);
		expect(bytes.subarray(startFragment, endFragment).toString("utf8")).toBe(fragment);
		expect(bytes.subarray(endFragment, endHtml).toString("utf8")).toBe(suffix);
	});
});

describe("handleCopyRenderedMd TUI picker", () => {
	test("mounts the full-screen CopySelector and copies the picked message as rendered HTML", async () => {
		const entries = [
			messageEntry("u1", "user", "First question"),
			assistantEntry("a1", "Latest **answer**\nwith 世界 👋"),
		];
		const driver = makePickerDriver(entries, { rows: 31 });
		const pending = driver.run();
		await Promise.resolve();

		expect(driver.customCalls).toHaveLength(1);
		expect(driver.capturedOptions).toEqual({ overlay: true, fullscreen: true, mouse: "any" });
		const node = driver.pickerNode!;
		expect(node.kind).toBe("picker");
		const props = pickerProps(node);
		expect(props.title).toBe(PICKER_TITLE);
		expect(props.items).toHaveLength(2);
		expect(props.selected).toBe("a1");
		const term = props.term!;
		expect(term.look).toBe("omp.copy");
		expect(term.role).toBe("omp.copy");
		expect(term.heading).toBe(PICKER_TITLE);
		expect(term.action).toBe(PICKER_ACTION_LABEL);
		expect(term.counter).toBe("2/2");
		expect(term.turns).toHaveLength(2);
		expect(term.turns[1]?.outlined).toBe(true);
		expect(term.turns[0]?.blocks[0]?.kind).toBe("col");
		expect(term.screenRows).toBe(31);
		expect(driver.sizeCalls).toBeGreaterThanOrEqual(1);
		const actions = props.actions ?? [];
		expect(actions[0]).toEqual({ id: "pick", label: "Copy HTML", keys: ["enter"], primary: true });
		expect(actions.at(-1)).toEqual({ id: "close", label: "Close", keys: ["esc"], end: true });

		driver.press(keyPress("enter"));
		await pending;

		expect(driver.clipboard.calls).toHaveLength(1);
		expect(driver.clipboard.calls[0]?.plainText).toBe("Latest **answer**\nwith 世界 👋");
		expect(driver.clipboard.calls[0]?.cfHtml).toContain("<strong>answer</strong>");
		expect(driver.clipboard.calls[0]?.cfHtml).toContain("世界 👋");
		expect(driver.notifications).toHaveLength(1);
		expect(driver.notifications[0]?.level).toBe("info");
		expect(driver.notifications[0]?.message).toContain(
			"Copied assistant message as rich HTML for Teams with plain Markdown fallback",
		);
		expect(driver.notifications[0]?.message).toContain("HTML,");
		expect(driver.notifications[0]?.message).toContain("Markdown)");
	});

	test("copies only after the picker resolves", async () => {
		const entries = [assistantEntry("a1", "answer")];
		const driver = makePickerDriver(entries);
		const pending = driver.run();
		await Promise.resolve();

		expect(driver.customCalls).toHaveLength(1);
		expect(driver.clipboard.calls).toHaveLength(0);
		expect(driver.notifications).toHaveLength(0);

		driver.press(keyPress("enter"));
		await pending;

		expect(driver.clipboard.calls).toHaveLength(1);
		expect(driver.notifications).toHaveLength(1);
	});

	test("descends into blocks and copies the focused fenced code block", async () => {
		const entries = [assistantEntry("a1", "# Report\n\n```js\nconst x = 1;\n```\n")];
		const driver = makePickerDriver(entries);
		const pending = driver.run();
		await Promise.resolve();
		const node = driver.pickerNode!;

		driver.press(keyPress("right"));
		const descendedTerm = pickerProps(node).term!;
		expect(descendedTerm.descended?.at).toBe(0);
		expect(descendedTerm.counter).toBe("1/1");
		expect(descendedTerm.descended?.blocks[0]?.caption).toBe("js code · 1 line");

		driver.press(keyPress("enter"));
		await pending;

		expect(driver.clipboard.calls).toHaveLength(1);
		expect(driver.clipboard.calls[0]?.plainText).toBe("const x = 1;");
		expect(driver.clipboard.calls[0]?.cfHtml).toContain('<pre><code class="language-js">const x = 1;\n</code></pre>');
		expect(driver.notifications[0]?.message).toContain("Copied js code as rich HTML for Teams");
	});

	test("cancels silently when the picker returns undefined", async () => {
		const entries = [assistantEntry("a1", "answer")];
		const driver = makePickerDriver(entries);
		const pending = driver.run();
		await Promise.resolve();

		driver.press(keyPress("escape"));
		await pending;

		expect(driver.clipboard.calls).toHaveLength(0);
		expect(driver.notifications).toHaveLength(0);
	});

	test("cancels when Esc backs out of the descended view first", async () => {
		const entries = [assistantEntry("a1", "```js\nconst x = 1;\n```")];
		const driver = makePickerDriver(entries);
		const pending = driver.run();
		await Promise.resolve();
		const node = driver.pickerNode!;

		driver.press(keyPress("right"));
		driver.press(keyPress("escape"));
		expect(pickerProps(node).term!.descended).toBeUndefined();
		expect(driver.notifications).toHaveLength(0);
		driver.press(keyPress("escape"));
		await pending;
		expect(driver.clipboard.calls).toHaveLength(0);
	});

	test("opens link blocks through the injected opener", async () => {
		const entries = [assistantEntry("a1", "See [Docs](https://example.com/?a=1&b=2)")];
		const driver = makePickerDriver(entries);
		const pending = driver.run();
		await Promise.resolve();

		driver.press(keyPress("right"));
		driver.press(keyPress("o"));
		await pending;

		expect(driver.opened).toEqual(["https://example.com/?a=1&b=2"]);
		expect(driver.clipboard.calls).toHaveLength(0);
		expect(driver.notifications).toEqual([
			{ message: "Opening link · Docs: https://example.com/?a=1&b=2", level: "info" },
		]);
	});

	test("reports opener failures without copying or throwing", async () => {
		const entries = [assistantEntry("a1", "See [Docs](https://example.com/?a=1&b=2)")];
		const driver = makePickerDriver(entries, {
			deps: {
				writeClipboard: async () => {},
				openTarget: () => {
					throw new Error("no browser");
				},
			},
		});
		const pending = driver.run();
		await Promise.resolve();

		driver.press(keyPress("right"));
		driver.press(keyPress("o"));
		await pending;

		expect(driver.clipboard.calls).toHaveLength(0);
		expect(driver.notifications).toEqual([
			{ message: "Failed to open link · Docs: no browser", level: "error" },
		]);
	});

	test("reports an empty branch in TUI without opening the picker", async () => {
		for (const entries of [
			[],
			[
				{ type: "custom", data: "ignored" },
				{ type: "label", label: "ignored" },
			],
		]) {
			const clipboard = makeClipboard();
			const { ctx, notifications, customCalls } = makeContext(entries, { mode: "tui" });

			await handleCopyRenderedMd("", ctx, clipboard.deps);

			expect(customCalls).toHaveLength(0);
			expect(clipboard.calls).toHaveLength(0);
			expect(notifications).toEqual([{ message: "No messages with text found in this session.", level: "error" }]);
		}
	});
});

describe("handleCopyRenderedMd non-TUI and ordinals", () => {
	test("defaults to the newest message without opening a picker outside TUI", async () => {
		for (const mode of ["rpc", "json", "print"] as const) {
			const entries = [
				{ type: "message", message: { role: "user", content: "older user" } },
				{ type: "message", message: { role: "assistant", content: "newest assistant" } },
			];
			const clipboard = makeClipboard();
			const { ctx, notifications, customCalls } = makeContext(entries, {
				mode,
				custom: async () => {
					throw new Error("custom must not be called outside TUI");
				},
			});

			await handleCopyRenderedMd("", ctx, clipboard.deps);

			expect(customCalls).toHaveLength(0);
			expect(clipboard.calls).toHaveLength(1);
			expect(clipboard.calls[0]?.plainText).toBe("newest assistant");
			expect(notifications).toHaveLength(1);
			expect(notifications[0]?.level).toBe("info");
			expect(notifications[0]?.message).toContain("Copied Assistant message #1 of 2");
			expect(notifications[0]?.message).toContain("as rich HTML for Teams with plain Markdown fallback");
		}
	});

	test("reports an empty branch outside TUI without copying", async () => {
		const clipboard = makeClipboard();
		const { ctx, notifications, customCalls } = makeContext([], { mode: "rpc" });

		await handleCopyRenderedMd("", ctx, clipboard.deps);

		expect(customCalls).toHaveLength(0);
		expect(clipboard.calls).toHaveLength(0);
		expect(notifications).toEqual([{ message: "No messages with text found in this session.", level: "error" }]);
	});

	test("uses an explicit ordinal without opening the picker in TUI", async () => {
		const entries = [
			{ type: "message", message: { role: "user", content: "first user" } },
			{ type: "message", message: { role: "assistant", content: "second assistant" } },
			{ type: "message", message: { role: "user", content: "third user" } },
		];
		const clipboard = makeClipboard();
		const { ctx, notifications, customCalls } = makeContext(entries, {
			mode: "tui",
			custom: async () => {
				throw new Error("custom must not be called when N is provided");
			},
		});

		await handleCopyRenderedMd(" 2 ", ctx, clipboard.deps);

		expect(customCalls).toHaveLength(0);
		expect(clipboard.calls).toHaveLength(1);
		expect(clipboard.calls[0]?.plainText).toBe("second assistant");
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.message).toContain("Copied Assistant message #2 of 3");
	});

	test("reports invalid arguments without opening the picker or copying", async () => {
		const clipboard = makeClipboard();
		const { ctx, notifications, customCalls } = makeContext([], { mode: "tui" });

		await handleCopyRenderedMd("0", ctx, clipboard.deps);

		expect(customCalls).toHaveLength(0);
		expect(clipboard.calls).toHaveLength(0);
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.level).toBe("error");
		expect(notifications[0]?.message).toContain("Invalid argument");
		expect(notifications[0]?.message).toContain("Usage: /copy-rendered-md [N]");
	});

	test("reports an out-of-range message without opening the picker or copying", async () => {
		const entries = [
			{ type: "message", message: { role: "user", content: "only user" } },
			{ type: "message", message: { role: "assistant", content: "only assistant" } },
		];
		const clipboard = makeClipboard();
		const { ctx, notifications, customCalls } = makeContext(entries, { mode: "tui" });

		await handleCopyRenderedMd("3", ctx, clipboard.deps);

		expect(customCalls).toHaveLength(0);
		expect(clipboard.calls).toHaveLength(0);
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.level).toBe("error");
		expect(notifications[0]?.message).toContain("Cannot copy message #3");
		expect(notifications[0]?.message).toContain("only 2 messages with text");
	});

	test("reports clipboard write errors without throwing", async () => {
		const entries = [assistantEntry("a1", "answer")];
		const driver = makePickerDriver(entries, {
			deps: {
				writeClipboard: async () => {
					throw new Error("clipboard exploded");
				},
				openTarget: () => {},
			},
		});
		const pending = driver.run();
		await Promise.resolve();
		driver.press(keyPress("enter"));
		await pending;

		expect(driver.notifications).toHaveLength(1);
		expect(driver.notifications[0]?.level).toBe("error");
		expect(driver.notifications[0]?.message).toContain("clipboard exploded");
	});

	test("does not propagate notification failures", async () => {
		const clipboard = makeClipboard();
		const { ctx, notifications } = makeContext([], { mode: "tui", throwOnNotify: true });

		await expect(handleCopyRenderedMd("not-a-number", ctx, clipboard.deps)).resolves.toBeUndefined();

		expect(clipboard.calls).toHaveLength(0);
		expect(notifications).toHaveLength(1);
	});
});

describe("TurnViews", () => {
	test("renders turns with md/code/text nodes and toggles expanded content", () => {
		const views = new TurnViews();
		const message: TranscriptMessage = {
			role: "assistant",
			content: [
				{ type: "text", text: "Hello **world**" },
				{ type: "thinking", thinking: "line one\nline two" },
				{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "echo hi" } },
			],
		};
		const blocks = views.blocks("turn-1", [
			message,
			{ role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "hi\n" }] },
		]);
		expect(blocks).toHaveLength(1);
		const col = blocks[0]!;
		expect(col.kind).toBe("col");
		const kinds = col.children().map(node => node.kind);
		expect(kinds).toContain("md");
		expect(kinds).toContain("text");
		expect(kinds).toContain("col");

		const before = uiNodeText(col);
		expect(before).toContain("Hello **world**");
		expect(before).toContain("Thinking · line one");
		expect(before).not.toContain("line two");
		expect(before).toContain("echo hi");

		views.toggleExpanded();
		const after = uiNodeText(col);
		expect(after).toContain("line one\nline two");
		expect(after).not.toContain("Thinking · line one");
	});

	test("renders user prompts as markdown", () => {
		const views = new TurnViews();
		const blocks = views.blocks("u1", [{ role: "user", content: "Ask **me**" }]);
		expect(blocks).toHaveLength(1);
		const md = blocks[0]!.children()[0]!;
		expect(md.kind).toBe("md");
		expect(uiNodeText(md)).toBe("Ask **me**");
	});

	test("builds nodes once per key", () => {
		const views = new TurnViews();
		let builds = 0;
		const a = views.nodes("once", () => {
			builds++;
			return null;
		});
		const b = views.nodes("once", () => {
			builds++;
			return null;
		});
		expect(builds).toBe(1);
		expect(a).toBe(b);
	});
});

describe("vendored transcript helpers", () => {
	test("isTranscriptEntry keeps message and custom_message entries", () => {
		expect(isTranscriptEntry({ type: "message", id: "1", message: { role: "user", content: "hi" } })).toBe(true);
		expect(isTranscriptEntry({ type: "custom_message", id: "2", content: "hi" })).toBe(true);
		expect(isTranscriptEntry({ type: "custom", id: "3" })).toBe(false);
		expect(isTranscriptEntry(null)).toBe(false);
		expect(isTranscriptEntry("message")).toBe(false);
	});

	test("transcriptEntryMessage restores custom messages with defaults", () => {
		const restored = transcriptEntryMessage({
			type: "custom_message",
			id: "c1",
			customType: "",
			content: "hello",
			timestamp: "2026-01-01T00:00:00.000Z",
		});
		expect(restored).toMatchObject({
			role: "custom",
			customType: "custom-message",
			content: "hello",
			display: false,
			attribution: "agent",
			timestamp: Date.parse("2026-01-01T00:00:00.000Z"),
		});
		expect(
			transcriptEntryMessage({ type: "custom_message", id: "bad", content: 42 } as unknown as TranscriptEntryLike),
		).toBeUndefined();
	});
});

describe("open target command builder", () => {
	test("builds per-platform opener commands", () => {
		expect(buildOpenCommand("https://example.com", { platform: "darwin" })).toEqual(["open", "https://example.com"]);
		expect(buildOpenCommand("https://example.com", { platform: "linux", isWsl: false })).toEqual([
			"xdg-open",
			"https://example.com",
		]);
	});

	test("opens Windows and WSL targets through PowerShell Start-Process with quoting", () => {
		const target = "https://example.com/?q='a'&b=1";
		for (const env of [
			{ platform: "win32" as const, powershell: "powershell.exe" },
			{ platform: "linux" as const, isWsl: true, powershell: "powershell.exe" },
		]) {
			const command = buildOpenCommand(target, env);
			expect(command.slice(0, 3)).toEqual(["powershell.exe", "-NoProfile", "-NonInteractive"]);
			expect(command[3]).toBe("-EncodedCommand");
			const script = Buffer.from(command.at(-1)!, "base64").toString("utf16le");
			expect(script).toContain("Start-Process 'https://example.com/?q=''a''&b=1'");
			expect(command).toEqual(powershellStartProcessCommand("powershell.exe", target));
		}
	});

	test("falls back to cmd start with a quoted target", () => {
		const target = 'https://example.com/?a=1&b="2"';
		const command = buildOpenCommand(target, {
			platform: "win32",
			powershell: "",
			cmdExe: "cmd.exe",
			which: () => null,
		});
		expect(command).toEqual(cmdStartCommand("cmd.exe", target));
		expect(command.at(-1)).toBe('start "" "https://example.com/?a=1&b=""2"""');
	});
});

describe("copyRenderedMdExtension", () => {
	test("registers the copy-rendered-md command", () => {
		const registered: { name: string; description?: string; handler?: unknown }[] = [];
		const pi = {
			registerCommand(name: string, options: { description?: string; handler?: unknown }) {
				registered.push({ name, ...options });
			},
		};

		copyRenderedMdExtension(pi as unknown as Parameters<typeof copyRenderedMdExtension>[0]);

		expect(registered).toHaveLength(1);
		expect(registered[0]?.name).toBe("copy-rendered-md");
		expect(registered[0]?.description).toContain("Copy a message");
		expect(registered[0]?.description).toContain("pick in TUI");
		expect(registered[0]?.description).toContain("N: 1 = latest");
		expect(registered[0]?.handler).toBe(handleCopyRenderedMd);
	});
});
