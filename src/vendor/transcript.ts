/**
 * Small transcript helpers vendored from `@oh-my-pi/pi-coding-agent@19.8.2`
 * (MIT) so the extension picker has no runtime dependency on internal host
 * subpaths. Behavior follows the originals in `session/transcript`.
 */
import type { TranscriptContentBlock, TranscriptEntryLike, TranscriptMessage } from "./types";

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Session entries that replay as transcript messages: persisted messages and custom messages. */
export function isTranscriptEntry(entry: unknown): entry is TranscriptEntryLike {
	return isRecord(entry) && (entry.type === "message" || entry.type === "custom_message");
}

export function isCustomMessageContent(content: unknown): boolean {
	return typeof content === "string" || Array.isArray(content);
}

function customMessageEntryMessage(entry: TranscriptEntryLike): TranscriptMessage | undefined {
	if (!isCustomMessageContent(entry.content)) return undefined;
	const customType =
		typeof entry.customType === "string" && entry.customType.length > 0 ? entry.customType : "custom-message";
	const display = typeof entry.display === "boolean" ? entry.display : false;
	const attribution = entry.attribution === "user" ? "user" : "agent";
	const timestamp = new Date(entry.timestamp ?? "").getTime();
	return {
		role: "custom",
		customType,
		content: entry.content ?? "",
		display,
		details: entry.details,
		attribution,
		...(entry.excludeFromContext === true ? { excludeFromContext: true } : {}),
		timestamp,
	};
}

/** Restore the message represented by a transcript entry. */
export function transcriptEntryMessage(entry: TranscriptEntryLike): TranscriptMessage | undefined {
	if (entry.type === "message") {
		const message = entry.message;
		return isRecord(message) && typeof message.role === "string" ? message : undefined;
	}
	return customMessageEntryMessage(entry);
}

export function messageContentParts(message: TranscriptMessage): readonly TranscriptContentBlock[] {
	return Array.isArray(message.content) ? message.content : [];
}

function isUserInvokedSkillPrompt(message: TranscriptMessage): boolean {
	return message.role === "custom" && message.customType === "skill-prompt" && message.attribution === "user";
}

function isUserTurnInitiator(message: TranscriptMessage): boolean {
	return (
		isUserInvokedSkillPrompt(message) ||
		((message.customType === "collab-prompt" || message.customType === "btw-inject") &&
			message.attribution === "user")
	);
}

/** Identify user-authored requests among transcript and metadata entries. */
export function isUserRequestEntry(entry: TranscriptEntryLike | { type: string }): boolean {
	if (entry.type === "message" && "message" in entry) {
		const message = (entry as TranscriptEntryLike).message;
		if (!message) return false;
		if (message.role === "user") return true;
		return message.role === "custom" && isUserTurnInitiator(message);
	}
	if (entry.type === "custom_message" && "content" in entry) {
		const message = customMessageEntryMessage(entry as TranscriptEntryLike);
		return message !== undefined && isUserTurnInitiator(message);
	}
	return false;
}

/** How many trailing entries a transcript selector replays at open; older history loads on demand. */
const RECENT_ENTRIES = 600;

/** Whether `entry` opens a selector turn: any message but a tool result, which folds into the call before it. */
function opensTurn(entry: TranscriptEntryLike): boolean {
	return entry.type === "message" ? entry.message?.role !== "toolResult" : isCustomMessageContent(entry.content);
}

/**
 * The tail of a long branch for replay: at most {@link RECENT_ENTRIES} entries, from the first
 * that opens a turn, so calls and their results stay together. Only when the whole window is
 * tool results does it reach back to the call they belong to; the whole branch when it is short.
 */
export function recentTranscriptEntries<T extends TranscriptEntryLike>(entries: readonly T[]): readonly T[] {
	if (entries.length <= RECENT_ENTRIES) return entries;
	const cut = entries.length - RECENT_ENTRIES;
	for (let index = cut; index < entries.length; index++) {
		if (opensTurn(entries[index]!)) return entries.slice(index);
	}
	for (let index = cut - 1; index > 0; index--) {
		if (opensTurn(entries[index]!)) return entries.slice(index);
	}
	return entries;
}

/** Compact title-model input for a user-invoked `/skill:<name>` prompt. */
function skillPromptTitleInput(input: {
	name?: string;
	args?: string;
	prompt?: string;
	queueChipText?: string;
}): string {
	const chip = input.queueChipText?.trim();
	if (chip) return chip;
	const prompt = input.prompt?.trim();
	if (prompt) return prompt;
	const name = input.name?.trim();
	const args = input.args?.trim();
	if (name && args) return `/skill:${name} ${args}`;
	if (name) return `/skill:${name}`;
	return args ?? "";
}

/** Title text for a persisted skill-prompt custom message. Never the expanded SKILL.md body. */
function titleTextFromSkillPrompt(message: TranscriptMessage): string | undefined {
	if (message.role !== "custom" || message.customType !== "skill-prompt" || message.attribution !== "user") {
		return undefined;
	}
	let name: string | undefined;
	let args: string | undefined;
	let prompt: string | undefined;
	let queueChipText: string | undefined;
	if (isRecord(message.details)) {
		if (typeof message.details.name === "string") name = message.details.name;
		if (typeof message.details.args === "string") args = message.details.args;
		if (typeof message.details.prompt === "string") prompt = message.details.prompt;
		if (typeof message.details.__queueChipText === "string") queueChipText = message.details.__queueChipText;
	}
	return skillPromptTitleInput({ name, args, prompt, queueChipText }) || undefined;
}

/** Editable user request text, preserving skill invocation syntax. */
export function userTurnDraft(entry: TranscriptEntryLike): string | undefined {
	const message = transcriptEntryMessage(entry);
	if (!message) return undefined;
	if (message.role === "user") return textContent(message.content ?? "");
	if (message.role !== "custom" || !isUserTurnInitiator(message)) return undefined;
	return titleTextFromSkillPrompt(message) ?? textContent(message.content ?? "");
}

/** Extract text blocks verbatim, optionally separating block boundaries. */
export function textContent(
	content: string | ReadonlyArray<{ type: string; text?: string }>,
	separator = "",
): string {
	if (typeof content === "string") return content;
	let text = "";
	let boundary = "";
	for (const block of content) {
		if (block.type !== "text") continue;
		text += boundary + (block.text ?? "");
		boundary = separator;
	}
	return text;
}
