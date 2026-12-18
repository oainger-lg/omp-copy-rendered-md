/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * Lightweight replacement for omp's transcript `TurnViews`
 * (`@oh-my-pi/pi-coding-agent@19.8.2`, MIT). It exposes the same
 * `blocks`/`nodes`/`toggleExpanded` interface the copy picker uses and draws
 * each turn with pi-tui `<md>`, `<code>`, and `<text>` nodes instead of
 * pulling in omp's full transcript tool-card closure.
 */
import {
	type Accessor,
	getOwner,
	type JSXNode,
	type Owner,
	resolveChildren,
	runWithOwner,
	signal,
	type UiNode,
	untrack,
} from "@oh-my-pi/pi-tui";
import { commandFromToolCall } from "./copy-targets";
import { isRecord, messageContentParts, textContent } from "./transcript";
import type { JobResultData, TranscriptContentBlock, TranscriptMessage } from "./types";

const COLLAPSED_LINES = 4;
const EXPANDED_LINES = 12;
const TOOL_TARGET_KEYS = ["command", "pattern", "path", "file_path", "query", "url", "code"] as const;

function clampLines(text: string, maxLines: number): string {
	const lines = text.split("\n");
	if (lines.length <= maxLines) return text;
	return `${lines.slice(0, maxLines).join("\n")}\n… +${lines.length - maxLines} more lines`;
}

function firstLine(text: string): string {
	return (text.split("\n").find(part => part.trim().length > 0) ?? "").replace(/\s+/g, " ").trim();
}

function toolSummary(args: Record<string, unknown>): string {
	for (const key of TOOL_TARGET_KEYS) {
		const value = args[key];
		if (typeof value === "string" && value.trim()) return firstLine(value);
	}
	try {
		const json = JSON.stringify(args);
		return json === undefined || json === "{}" ? "" : json;
	} catch {
		return "";
	}
}

function codeNode(text: string, lang: string | undefined, expanded: boolean): JSXNode {
	return <code text={clampLines(text, expanded ? EXPANDED_LINES : COLLAPSED_LINES)} lang={lang} wrap={true} />;
}

function thinkingNode(thinking: string, expanded: boolean): JSXNode {
	if (!expanded) {
		return <text spans={[{ t: `Thinking · ${firstLine(thinking)}`, s: "dim" }]} truncate="end" />;
	}
	return <text spans={[{ t: clampLines(thinking, EXPANDED_LINES), s: "dim" }]} wrap="word" />;
}

function toolResultNode(message: TranscriptMessage, expanded: boolean): JSXNode {
	const label = `${typeof message.toolName === "string" ? message.toolName : "tool"} result`;
	const output = textContent(message.content ?? "", "\n").trim();
	if (!output) return <text spans={[{ t: label, s: "dim" }]} />;
	return (
		<col gap="xs">
			<text spans={[{ t: label, s: "dim" }]} />
			{codeNode(output, undefined, expanded)}
		</col>
	);
}

function toolCallNode(
	name: string,
	args: Record<string, unknown>,
	result: TranscriptMessage | undefined,
	expanded: boolean,
): JSXNode {
	const command = commandFromToolCall({ name, arguments: args });
	const summary = toolSummary(args);
	const head = command ? (
		codeNode(command.code, command.language, expanded)
	) : (
		<text
			spans={[{ t: name, s: "strong" }, ...(summary ? [{ t: ` ${summary}`, s: "dim" }] : [])]}
			wrap="word"
		/>
	);
	const output = result ? textContent(result.content ?? "", "\n").trim() : "";
	if (!output) return head;
	return (
		<col gap="xs">
			{head}
			{codeNode(output, undefined, expanded)}
		</col>
	);
}

function messageContentText(message: TranscriptMessage, separator = "\n"): string {
	return textContent(message.content ?? "", separator);
}

function genericMessageNode(message: TranscriptMessage, expanded: boolean): JSXNode {
	if (message.role === "toolResult") return toolResultNode(message, expanded);
	if (message.role === "bashExecution") {
		const command = typeof message.command === "string" ? message.command : "";
		const output = typeof message.output === "string" ? message.output : "";
		return (
			<col gap="xs">
				{command ? codeNode(command, "bash", expanded) : null}
				{output.trim() ? codeNode(output, undefined, expanded) : null}
			</col>
		);
	}
	if (message.role === "pythonExecution") {
		const code = typeof message.code === "string" ? message.code : "";
		const output = typeof message.output === "string" ? message.output : "";
		return (
			<col gap="xs">
				{code ? codeNode(code, "python", expanded) : null}
				{output.trim() ? codeNode(output, undefined, expanded) : null}
			</col>
		);
	}
	if (message.role === "compactionSummary" || message.role === "branchSummary") {
		const summary = typeof message.summary === "string" ? message.summary.trim() : "";
		return summary ? <md text={summary} /> : null;
	}
	if (message.role === "custom" || message.role === "hookMessage") {
		const text = messageContentText(message).trim();
		return text ? <md text={text} /> : null;
	}
	const text = messageContentText(message).trim();
	return text ? <md text={text} /> : null;
}

function assistantNode(
	message: TranscriptMessage,
	results: readonly TranscriptMessage[],
	expanded: boolean,
): JSXNode[] {
	const out: JSXNode[] = [];
	const consumed = new Set<TranscriptMessage>();
	for (const part of messageContentParts(message) as readonly TranscriptContentBlock[]) {
		if (part.type === "text") {
			const text = typeof part.text === "string" ? part.text : "";
			if (text.trim()) out.push(<md text={text} />);
		} else if (part.type === "thinking") {
			const thinking = typeof part.thinking === "string" ? part.thinking : "";
			if (thinking.trim()) out.push(thinkingNode(thinking, expanded));
		} else if (part.type === "toolCall") {
			const name = typeof part.name === "string" ? part.name : "tool";
			const args = isRecord(part.arguments) ? part.arguments : {};
			const id = typeof part.id === "string" ? part.id : undefined;
			const result = results.find(candidate => {
				if (candidate.role !== "toolResult") return false;
				return id === undefined || typeof candidate.toolCallId !== "string" || candidate.toolCallId === id;
			});
			if (result) consumed.add(result);
			out.push(toolCallNode(name, args, result, expanded));
		} else if (part.type === "image") {
			out.push(<text spans={[{ t: "[image]", s: "muted" }]} />);
		}
	}
	for (const result of results) {
		if (!consumed.has(result)) out.push(genericMessageNode(result, expanded));
	}
	return out;
}

function TurnBlocks(props: {
	readonly messages: readonly TranscriptMessage[];
	readonly expanded: Accessor<boolean>;
}): JSXNode {
	return (
		<col gap="xs">
			{() => {
				const expanded = props.expanded();
				const [first, ...rest] = props.messages;
				if (!first) return null;
				if (first.role === "user") {
					const out: JSXNode[] = [];
					const text = messageContentText(first).trim();
					if (text) out.push(<md text={text} />);
					for (const message of rest) out.push(genericMessageNode(message, expanded));
					return out.length > 0 ? out : null;
				}
				if (first.role === "assistant") {
					const out = assistantNode(first, rest, expanded);
					return out.length > 0 ? out : null;
				}
				const out: JSXNode[] = [];
				for (const message of props.messages) out.push(genericMessageNode(message, expanded));
				return out.length > 0 ? out : null;
			}}
		</col>
	);
}

/** Nodes of each selector turn, built on first draw and owned by the creating screen. */
export class TurnViews {
	readonly #owner: Owner | null = getOwner();
	readonly #views = new Map<string, Accessor<readonly UiNode[]>>();
	readonly #expanded = signal(false);

	constructor(_jobResults?: ReadonlyMap<string, JobResultData>) {}

	/** The blocks of the turn keyed `key` drawing `messages`. */
	blocks(key: string, messages: readonly TranscriptMessage[]): readonly UiNode[] {
		return this.nodes(key, () => <TurnBlocks messages={messages} expanded={this.#expanded} />);
	}

	/** The nodes `view` builds, built once per `key`. */
	nodes(key: string, view: () => JSXNode): readonly UiNode[] {
		let nodes = this.#views.get(key);
		if (!nodes) {
			nodes = runWithOwner(this.#owner, () => untrack(() => resolveChildren(view())));
			this.#views.set(key, nodes);
		}
		return nodes();
	}

	/** Expand or fold every turn's tool output and thinking. */
	toggleExpanded(): void {
		this.#expanded.set(!this.#expanded.peek());
	}
}
