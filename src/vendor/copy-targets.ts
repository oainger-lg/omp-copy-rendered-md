/**
 * Runnable-command extraction vendored from
 * `@oh-my-pi/pi-coding-agent@19.8.2` (MIT)
 * (`modes/view-model/overlays/copy-targets.ts`).
 */
import { isRecord } from "./transcript";

export interface LastCommand {
	kind: "bash" | "eval";
	code: string;
	/** Highlight language: "bash" for bash, or the resolved eval language ("python"/"javascript"). */
	language: string;
}

function extractEvalCode(args: unknown): { code: string; language: string } | undefined {
	if (!isRecord(args)) return undefined;
	const cells = Array.isArray(args.cells) ? args.cells : typeof args.code === "string" ? [args] : undefined;
	if (!cells) return undefined;

	const codeBlocks: string[] = [];
	let language = "python";
	let languageResolved = false;
	for (const cell of cells) {
		if (!isRecord(cell)) continue;
		const code = cell.code;
		if (typeof code !== "string" || code.length === 0) continue;
		codeBlocks.push(code);
		if (!languageResolved) {
			const lang = cell.language;
			language = lang === "js" ? "javascript" : "python";
			languageResolved = true;
		}
	}

	return codeBlocks.length > 0 ? { code: codeBlocks.join("\n\n"), language } : undefined;
}

/** Runnable command carried by a `bash`/`eval` tool call, if any. */
export function commandFromToolCall(tc: {
	readonly name: string;
	readonly arguments: Record<string, unknown>;
}): LastCommand | undefined {
	if (tc.name === "bash" && typeof tc.arguments.command === "string") {
		return { kind: "bash", code: tc.arguments.command, language: "bash" };
	}
	if (tc.name === "eval") {
		const evalResult = extractEvalCode(tc.arguments);
		if (evalResult) return { kind: "eval", code: evalResult.code, language: evalResult.language };
	}
	return undefined;
}
