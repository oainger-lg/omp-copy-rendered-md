import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import copyRenderedMdExtension, {
	buildCfHtml,
	buildPickerOptions,
	collectSelectableMessages,
	extractMessageText,
	handleCopyRenderedMd,
	parseReplyOrdinal,
	PICKER_TITLE,
	previewMessageText,
	renderMarkdownToHtml,
	selectMessage,
	type CopyRenderedMdContext,
	type CopyRenderedMdDependencies,
	type CopyRenderedMdDialogOptions,
	type CopyRenderedMdMode,
	type CopyRenderedMdPickerOption,
} from "../src/index";

const originalSpawn = Bun.spawn;

beforeEach(() => {
	// No test may fall through to the real Windows clipboard.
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

interface SelectCall {
	title: string;
	options: (string | CopyRenderedMdPickerOption)[];
	dialogOptions?: CopyRenderedMdDialogOptions;
}

interface ContextOptions {
	mode?: CopyRenderedMdMode;
	select?: (
		title: string,
		options: (string | CopyRenderedMdPickerOption)[],
		dialogOptions?: CopyRenderedMdDialogOptions,
	) => Promise<string | undefined>;
	throwOnNotify?: boolean;
}

function makeContext(entries: readonly unknown[], options: ContextOptions = {}) {
	const notifications: Notification[] = [];
	const selectCalls: SelectCall[] = [];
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
			async select(title, selectOptions, dialogOptions) {
				selectCalls.push({ title, options: selectOptions, dialogOptions });
				if (options.select) return options.select(title, selectOptions, dialogOptions);
				return undefined;
			},
		},
	};
	return { ctx, notifications, selectCalls };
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

function optionLabel(option: string | CopyRenderedMdPickerOption): string {
	return typeof option === "string" ? option : option.label;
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

describe("previewMessageText", () => {
	test("collapses whitespace and trims", () => {
		expect(previewMessageText("  first line\n\n  second\tline  ")).toBe("first line second line");
	});

	test("truncates long previews with an ellipsis", () => {
		const preview = previewMessageText("a".repeat(100), 20);
		expect(preview).toBe(`${"a".repeat(19)}…`);
		expect(preview.length).toBe(20);
	});

	test("truncates on code point boundaries", () => {
		expect(previewMessageText("😀".repeat(10), 4)).toBe("😀😀😀…");
	});
});

describe("buildPickerOptions", () => {
	test("labels chronological messages with newest-first ordinals and single-line previews", () => {
		const longText = `Latest answer\n${"x".repeat(100)}`;
		const options = buildPickerOptions([
			{ role: "user", text: "Oldest\nquestion" },
			{ role: "assistant", text: "Middle   answer" },
			{ role: "assistant", text: longText },
		]);

		expect(options).toHaveLength(3);
		expect(options[0]?.label).toBe("#3 User · Oldest question");
		expect(options[1]?.label).toBe("#2 Assistant · Middle answer");
		const newest = options[2]?.label ?? "";
		expect(newest.startsWith("#1 Assistant · Latest answer x")).toBe(true);
		expect(newest.endsWith("…")).toBe(true);
		expect(newest).not.toMatch(/[\r\n]/);
		const preview = newest.split(" · ")[1] ?? "";
		expect(Array.from(preview).length).toBeLessThanOrEqual(80);
		expect(new Set(options.map(option => option.label)).size).toBe(3);
		expect(options.map(option => /^#(\d+) /.exec(option.label)?.[1])).toEqual(["3", "2", "1"]);
	});

	test("keeps labels unique for identical messages", () => {
		const options = buildPickerOptions([
			{ role: "assistant", text: "same text" },
			{ role: "assistant", text: "same text" },
		]);
		expect(options.map(option => option.label)).toEqual([
			"#2 Assistant · same text",
			"#1 Assistant · same text",
		]);
		expect(new Set(options.map(option => option.label)).size).toBe(2);
	});

	test("returns an empty list for no messages", () => {
		expect(buildPickerOptions([])).toEqual([]);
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

describe("handleCopyRenderedMd", () => {
	test("opens a chronological picker in TUI and copies the newest message on selection", async () => {
		const entries = [
			{ type: "message", message: { role: "user", content: "first question" } },
			{
				type: "message",
				message: { role: "assistant", content: [{ type: "text", text: "Latest answer\nwith 世界 👋" }] },
			},
		];
		const clipboard = makeClipboard();
		const { ctx, notifications, selectCalls } = makeContext(entries, {
			mode: "tui",
			select: async (_title, options) => optionLabel(options[options.length - 1]!),
		});

		await handleCopyRenderedMd("", ctx, clipboard.deps);

		expect(selectCalls).toHaveLength(1);
		const call = selectCalls[0]!;
		expect(call.title).toBe(PICKER_TITLE);
		expect(call.options.map(optionLabel)).toEqual([
			"#2 User · first question",
			"#1 Assistant · Latest answer with 世界 👋",
		]);
		expect(call.dialogOptions?.initialIndex).toBe(1);
		expect(call.dialogOptions?.helpText).toBeTruthy();
		expect(clipboard.calls).toHaveLength(1);
		expect(clipboard.calls[0]?.plainText).toBe("Latest answer\nwith 世界 👋");
		expect(clipboard.calls[0]?.cfHtml).toContain("Latest answer");
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.level).toBe("info");
		expect(notifications[0]?.message).toContain("Copied Assistant message #1 of 2");
		expect(notifications[0]?.message).toContain("as rich HTML for Teams with plain Markdown fallback");
	});

	test("copies only after the picker resolves", async () => {
		const entries = [{ type: "message", message: { role: "assistant", content: "answer" } }];
		const { promise: pendingSelection, resolve } = Promise.withResolvers<string | undefined>();
		const clipboard = makeClipboard();
		const { ctx, notifications, selectCalls } = makeContext(entries, {
			mode: "tui",
			select: () => pendingSelection,
		});

		const pendingCopy = handleCopyRenderedMd("", ctx, clipboard.deps);
		await Promise.resolve();

		expect(selectCalls).toHaveLength(1);
		expect(clipboard.calls).toHaveLength(0);
		expect(notifications).toHaveLength(0);

		resolve(optionLabel(selectCalls[0]!.options[0]!));
		await pendingCopy;

		expect(clipboard.calls).toHaveLength(1);
		expect(notifications).toHaveLength(1);
	});

	test("maps a picker label to the matching older user message", async () => {
		const entries = [
			{ type: "message", message: { role: "user", content: "first question" } },
			{ type: "message", message: { role: "assistant", content: "second answer" } },
			{ type: "message", message: { role: "assistant", content: "third answer" } },
		];
		const clipboard = makeClipboard();
		const { ctx, notifications, selectCalls } = makeContext(entries, {
			mode: "tui",
			select: async (_title, options) => optionLabel(options[0]!),
		});

		await handleCopyRenderedMd("", ctx, clipboard.deps);

		expect(selectCalls[0]?.options.map(optionLabel)).toEqual([
			"#3 User · first question",
			"#2 Assistant · second answer",
			"#1 Assistant · third answer",
		]);
		expect(clipboard.calls[0]?.plainText).toBe("first question");
		expect(notifications[0]?.message).toContain("Copied User message #3 of 3");
	});

	test("cancels silently when the picker returns undefined", async () => {
		const entries = [
			{ type: "message", message: { role: "user", content: "question" } },
			{ type: "message", message: { role: "assistant", content: "answer" } },
		];
		const clipboard = makeClipboard();
		const { ctx, notifications, selectCalls } = makeContext(entries, {
			mode: "tui",
			select: async () => undefined,
		});

		await handleCopyRenderedMd("", ctx, clipboard.deps);

		expect(selectCalls).toHaveLength(1);
		expect(clipboard.calls).toHaveLength(0);
		expect(notifications).toHaveLength(0);
	});

	test("reports an empty branch in TUI without opening the picker", async () => {
		const entries = [
			{ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "hidden" }] } },
			{ type: "custom", data: "ignored" },
			{ type: "message", message: { role: "user", content: "   " } },
		];
		const clipboard = makeClipboard();
		const { ctx, notifications, selectCalls } = makeContext(entries, { mode: "tui" });

		await handleCopyRenderedMd("", ctx, clipboard.deps);

		expect(selectCalls).toHaveLength(0);
		expect(clipboard.calls).toHaveLength(0);
		expect(notifications).toEqual([{ message: "No messages with text found in this session.", level: "error" }]);
	});

	test("defaults to the newest message without a picker outside TUI", async () => {
		for (const mode of ["rpc", "json", "print"] as const) {
			const entries = [
				{ type: "message", message: { role: "user", content: "older user" } },
				{ type: "message", message: { role: "assistant", content: "newest assistant" } },
			];
			const clipboard = makeClipboard();
			const { ctx, notifications, selectCalls } = makeContext(entries, {
				mode,
				select: async () => {
					throw new Error("select must not be called outside TUI");
				},
			});

			await handleCopyRenderedMd("", ctx, clipboard.deps);

			expect(selectCalls).toHaveLength(0);
			expect(clipboard.calls).toHaveLength(1);
			expect(clipboard.calls[0]?.plainText).toBe("newest assistant");
			expect(notifications).toHaveLength(1);
			expect(notifications[0]?.level).toBe("info");
			expect(notifications[0]?.message).toContain("Copied Assistant message #1 of 2");
		}
	});

	test("reports an empty branch outside TUI without copying", async () => {
		const clipboard = makeClipboard();
		const { ctx, notifications, selectCalls } = makeContext([], { mode: "rpc" });

		await handleCopyRenderedMd("", ctx, clipboard.deps);

		expect(selectCalls).toHaveLength(0);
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
		const { ctx, notifications, selectCalls } = makeContext(entries, {
			mode: "tui",
			select: async () => {
				throw new Error("select must not be called when N is provided");
			},
		});

		await handleCopyRenderedMd(" 2 ", ctx, clipboard.deps);

		expect(selectCalls).toHaveLength(0);
		expect(clipboard.calls).toHaveLength(1);
		expect(clipboard.calls[0]?.plainText).toBe("second assistant");
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.message).toContain("Copied Assistant message #2 of 3");
	});

	test("reports invalid arguments without opening the picker or copying", async () => {
		const clipboard = makeClipboard();
		const { ctx, notifications, selectCalls } = makeContext([], { mode: "tui" });

		await handleCopyRenderedMd("0", ctx, clipboard.deps);

		expect(selectCalls).toHaveLength(0);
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
		const { ctx, notifications, selectCalls } = makeContext(entries, { mode: "tui" });

		await handleCopyRenderedMd("3", ctx, clipboard.deps);

		expect(selectCalls).toHaveLength(0);
		expect(clipboard.calls).toHaveLength(0);
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.level).toBe("error");
		expect(notifications[0]?.message).toContain("Cannot copy message #3");
		expect(notifications[0]?.message).toContain("only 2 messages with text");
	});

	test("does not propagate notification failures", async () => {
		const clipboard = makeClipboard();
		const { ctx, notifications } = makeContext([], { mode: "tui", throwOnNotify: true });

		await expect(handleCopyRenderedMd("not-a-number", ctx, clipboard.deps)).resolves.toBeUndefined();

		expect(clipboard.calls).toHaveLength(0);
		expect(notifications).toHaveLength(1);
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
