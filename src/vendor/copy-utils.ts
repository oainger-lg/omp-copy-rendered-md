/**
 * Display-text helpers matching the small pieces of
 * `@oh-my-pi/pi-coding-agent@19.8.2` (MIT)
 * (`extensibility/inventory/display-text`, `utils/render-utils`) the picker uses.
 */
export const TRUNCATE_LENGTHS = {
	CONTENT: 80,
} as const;

const CONTROL_CHARS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/** Strip control characters, expand tabs, and collapse line breaks to spaces. */
export function sanitizeDisplaySingleLine(text: string): string {
	return text.replace(CONTROL_CHARS, "").replaceAll("\t", "    ").replace(/[\r\n]+/g, " ");
}

/** Collapse a multi-line string into a single line and truncate it to `maxWidth` characters. */
export function previewLine(text: string, maxWidth: number): string {
	const line = text.replace(/\s+/g, " ").trim();
	const chars = Array.from(line);
	const limit = Math.max(1, maxWidth);
	if (chars.length <= limit) return line;
	return `${chars.slice(0, limit - 1).join("").trimEnd()}…`;
}
