import { afterEach, describe, expect, test } from "bun:test";
import copyRenderedMdExtension, {
	buildCfHtml,
	collectAssistantReplies,
	extractAssistantReply,
	handleCopyRenderedMd,
	parseReplyOrdinal,
	renderMarkdownToHtml,
	selectAssistantReply,
	type CopyRenderedMdContext,
} from "../src/index";

const originalSpawn = Bun.spawn;

afterEach(() => {
	Bun.spawn = originalSpawn;
});

function spyOnSpawn(): { calls: number } {
	const spy = { calls: 0 };
	Bun.spawn = (() => {
		spy.calls += 1;
		throw new Error("Bun.spawn must not be called");
	}) as unknown as typeof Bun.spawn;
	return spy;
}

interface Notification {
	message: string;
	level?: string;
}

function makeContext(
	entries: readonly unknown[],
	notifications: Notification[] = [],
	options: { throwOnNotify?: boolean } = {},
): CopyRenderedMdContext {
	return {
		sessionManager: {
			getBranch: () => entries,
		},
		ui: {
			notify(message, level) {
				notifications.push({ message, level });
				if (options.throwOnNotify) throw new Error("notify failed");
			},
		},
	};
}

describe("parseReplyOrdinal", () => {
	test("defaults empty and whitespace-only arguments to the latest reply", () => {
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

describe("extractAssistantReply", () => {
	test("trims string content", () => {
		expect(extractAssistantReply({ role: "assistant", content: "  hello  " })).toBe("hello");
	});

	test("joins multiple text blocks with blank lines", () => {
		const message = {
			role: "assistant",
			content: [
				{ type: "text", text: "first" },
				{ type: "thinking", thinking: "hidden reasoning" },
				{ type: "toolCall", id: "call-1", name: "bash", arguments: {} },
				{ type: "text", text: "second" },
				{ type: "text", text: "   " },
				{ type: "text", text: "third" },
			],
		};
		expect(extractAssistantReply(message)).toBe("first\n\nsecond\n\nthird");
	});

	test("ignores thinking/toolCall blocks and empty text messages", () => {
		expect(
			extractAssistantReply({
				content: [
					{ type: "thinking", thinking: "only thinking" },
					{ type: "toolCall", id: "call-1", name: "read", arguments: {} },
					{ type: "text", text: "  \n\t " },
				],
			}),
		).toBe("");
	});

	test("returns empty string for missing or malformed messages", () => {
		expect(extractAssistantReply(null)).toBe("");
		expect(extractAssistantReply("just text")).toBe("");
		expect(extractAssistantReply({})).toBe("");
		expect(extractAssistantReply({ content: 42 })).toBe("");
	});
});

describe("collectAssistantReplies", () => {
	test("collects assistant replies in order and ignores other entries", () => {
		const entries = [
			{ type: "message", message: { role: "user", content: "user text" } },
			{ type: "message", message: { role: "assistant", content: [{ type: "text", text: "one" }] } },
			{ type: "custom", data: "ignored" },
			{ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "hidden" }] } },
			{ type: "message", message: { role: "assistant", content: "two" } },
			{
				type: "message",
				message: {
					role: "assistant",
					content: [
						{ type: "text", text: "three-a" },
						{ type: "text", text: "three-b" },
					],
				},
			},
			null,
			{ type: "message" },
		];
		expect(collectAssistantReplies(entries)).toEqual(["one", "two", "three-a\n\nthree-b"]);
	});

	test("returns an empty list for an empty branch", () => {
		expect(collectAssistantReplies([])).toEqual([]);
	});
});

describe("selectAssistantReply", () => {
	const entries = [
		{ type: "message", message: { role: "assistant", content: "oldest" } },
		{ type: "message", message: { role: "assistant", content: "middle" } },
		{ type: "message", message: { role: "assistant", content: "latest" } },
	];

	test("selects the latest reply and Nth-most-recent replies", () => {
		expect(selectAssistantReply(entries, 1)).toEqual({ ok: true, text: "latest", ordinal: 1, total: 3 });
		expect(selectAssistantReply(entries, 2)).toEqual({ ok: true, text: "middle", ordinal: 2, total: 3 });
		expect(selectAssistantReply(entries, 3)).toEqual({ ok: true, text: "oldest", ordinal: 3, total: 3 });
	});

	test("reports an empty branch", () => {
		expect(selectAssistantReply([], 1)).toEqual({
			ok: false,
			message: "No assistant replies with text found in this session.",
		});
	});

	test("reports out-of-range ordinals with singular and plural counts", () => {
		const tooHigh = selectAssistantReply(entries, 4);
		expect(tooHigh.ok).toBe(false);
		if (!tooHigh.ok) {
			expect(tooHigh.message).toContain("Cannot copy assistant reply #4");
			expect(tooHigh.message).toContain("only 3 assistant replies with text");
		}

		const single = selectAssistantReply([entries[0]], 2);
		expect(single.ok).toBe(false);
		if (!single.ok) {
			expect(single.message).toContain("Cannot copy assistant reply #2");
			expect(single.message).toContain("only 1 assistant reply with text");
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
	test("reports invalid arguments without touching the clipboard", async () => {
		const spawnSpy = spyOnSpawn();
		const notifications: Notification[] = [];
		const ctx = makeContext([], notifications);

		await handleCopyRenderedMd("0", ctx);

		expect(spawnSpy.calls).toBe(0);
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.level).toBe("error");
		expect(notifications[0]?.message).toContain("Invalid argument");
		expect(notifications[0]?.message).toContain("Usage: /copy-rendered-md [N]");
	});

	test("reports an empty branch without touching the clipboard", async () => {
		const spawnSpy = spyOnSpawn();
		const notifications: Notification[] = [];
		const ctx = makeContext([], notifications);

		await handleCopyRenderedMd("", ctx);

		expect(spawnSpy.calls).toBe(0);
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.level).toBe("error");
		expect(notifications[0]?.message).toBe("No assistant replies with text found in this session.");
	});

	test("reports an out-of-range reply without touching the clipboard", async () => {
		const spawnSpy = spyOnSpawn();
		const notifications: Notification[] = [];
		const ctx = makeContext(
			[{ type: "message", message: { role: "assistant", content: "only reply" } }],
			notifications,
		);

		await handleCopyRenderedMd("2", ctx);

		expect(spawnSpy.calls).toBe(0);
		expect(notifications).toHaveLength(1);
		expect(notifications[0]?.level).toBe("error");
		expect(notifications[0]?.message).toContain("Cannot copy assistant reply #2");
		expect(notifications[0]?.message).toContain("only 1 assistant reply with text");
	});

	test("does not propagate notification failures", async () => {
		const spawnSpy = spyOnSpawn();
		const notifications: Notification[] = [];
		const ctx = makeContext([], notifications, { throwOnNotify: true });

		await expect(handleCopyRenderedMd("not-a-number", ctx)).resolves.toBeUndefined();

		expect(spawnSpy.calls).toBe(0);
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
		expect(registered[0]?.description).toContain("Copy an assistant reply");
		expect(registered[0]?.handler).toBe(handleCopyRenderedMd);
	});
});
