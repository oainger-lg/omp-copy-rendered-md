import { existsSync } from "node:fs";
import { isWSL, resolvePowerShell } from "../platform";

export interface OpenTargetEnvironment {
	readonly platform?: NodeJS.Platform;
	readonly isWsl?: boolean;
	readonly powershell?: string;
	readonly cmdExe?: string;
	readonly which?: (name: string) => string | null;
}

/** `Start-Process` with the target as an encoded single-quoted PowerShell literal. */
export function powershellStartProcessCommand(powershell: string, target: string): string[] {
	const script = `$ErrorActionPreference='Stop';Start-Process '${target.replaceAll("'", "''")}'`;
	return [
		powershell,
		"-NoProfile",
		"-NonInteractive",
		"-EncodedCommand",
		Buffer.from(script, "utf16le").toString("base64"),
	];
}

/** `cmd.exe /c start "" "<target>"` with embedded quotes doubled. */
export function cmdStartCommand(cmdExe: string, target: string): string[] {
	return [cmdExe, "/d", "/c", `start "" "${target.replaceAll('"', '""')}"`];
}

/** Resolve the opener command for `target` on this platform. */
export function buildOpenCommand(target: string, env: OpenTargetEnvironment = {}): string[] {
	const platform = env.platform ?? process.platform;
	const which = env.which ?? ((name: string) => Bun.which(name));
	const wsl = env.isWsl ?? (platform === "linux" && isWSL());

	if (platform === "darwin") return ["open", target];

	if (platform === "win32" || wsl) {
		const powershell = env.powershell ?? resolvePowerShell();
		if (powershell) return powershellStartProcessCommand(powershell, target);

		const cmdExe =
			env.cmdExe ??
			which("cmd.exe") ??
			(wsl && existsSync("/mnt/c/Windows/System32/cmd.exe") ? "/mnt/c/Windows/System32/cmd.exe" : undefined);
		if (cmdExe) return cmdStartCommand(cmdExe, target);
		if (platform === "win32") {
			throw new Error("Cannot open link: neither Windows PowerShell nor cmd.exe was found.");
		}
	}

	return ["xdg-open", target];
}

/** Open a URL or file path with the platform's default handler. */
export async function openTarget(target: string, env: OpenTargetEnvironment = {}): Promise<void> {
	const command = buildOpenCommand(target, env);
	const platform = env.platform ?? process.platform;
	const proc = Bun.spawn(command, {
		stdin: "ignore",
		stdout: "ignore",
		stderr: "ignore",
		windowsHide: platform === "win32",
	});
	const exitCode = await proc.exited;
	if (typeof exitCode === "number" && exitCode !== 0) {
		throw new Error(`${command[0]} exited with status ${exitCode}`);
	}
}
