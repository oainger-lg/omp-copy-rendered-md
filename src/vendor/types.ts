import type { UiNode } from "@oh-my-pi/pi-tui";

/** One content block of a transcript message, kept structurally loose for vendored UI code. */
export interface TranscriptContentBlock {
	readonly type: string;
	readonly text?: string;
	readonly thinking?: string;
	readonly id?: string;
	readonly name?: string;
	readonly arguments?: Record<string, unknown>;
	readonly [key: string]: unknown;
}

export type TranscriptMessageContent = string | readonly TranscriptContentBlock[];

/** The message roles the transcript UI reads, in one structural shape. */
export interface TranscriptMessage {
	readonly role: string;
	readonly content?: TranscriptMessageContent;
	readonly toolName?: string;
	readonly toolCallId?: string;
	readonly command?: string;
	readonly output?: string;
	readonly code?: string;
	readonly summary?: string;
	readonly customType?: string;
	readonly attribution?: string;
	readonly details?: unknown;
	readonly display?: boolean;
	readonly excludeFromContext?: boolean;
	readonly timestamp?: number;
	readonly [key: string]: unknown;
}

/** Persisted transcript entry (`message` or `custom_message`). */
export interface TranscriptEntryLike {
	readonly type: "message" | "custom_message";
	readonly id: string;
	readonly parentId?: string | null;
	readonly timestamp?: string;
	readonly message?: TranscriptMessage;
	readonly content?: TranscriptMessageContent;
	readonly customType?: string;
	readonly details?: unknown;
	readonly display?: boolean;
	readonly attribution?: string;
	readonly excludeFromContext?: boolean;
	readonly [key: string]: unknown;
}

/** Where picked content came from in the transcript. */
export interface CopyPickSource {
	entry: TranscriptEntryLike;
	/** The inner block, when the pick happened in the descended block view. */
	block?: CopyBlock;
}

/** One copyable inner block of a transcript turn. */
export interface CopyBlock {
	/** Short kind label ("code · ts", "bash command", "read result", …). */
	label: string;
	/** Exact text placed on the clipboard. */
	content: string;
	/** Transcript entry that produced this block. */
	entry: TranscriptEntryLike;
	/** Markdown code/quote block, or a bash/eval tool-call command. */
	kind?: "code" | "quote" | "command";
	/** Highlight language for the block preview. */
	language?: string;
	/** Set for link blocks: the URL `o` opens. `content` is the same URL. */
	href?: string;
}

/** A job result frame of the transcript (unused by the lightweight TurnViews). */
export interface JobResultData {
	readonly result?: unknown;
}

/** One turn as the `omp.copy` look draws it. */
export type CopyLookTurn = {
	readonly blocks: readonly UiNode[];
	readonly outlined: boolean;
	readonly count: number;
};

/** One inner block while descended. */
export type CopyLookBlock = {
	readonly caption: string;
	readonly body: readonly UiNode[];
	readonly focused: boolean;
	readonly link: boolean;
};

/** The look's term facts (matches omp's `omp.copy` picker look). */
export type CopyLookTerm = {
	readonly look: "omp.copy";
	readonly role: "omp.copy";
	readonly heading?: string;
	readonly turns: readonly CopyLookTurn[];
	readonly descended?: { readonly at: number; readonly blocks: readonly CopyLookBlock[] };
	readonly counter: string;
	readonly action: string;
	readonly opens: boolean;
	readonly truncated: boolean;
	readonly screenRows?: number;
};
