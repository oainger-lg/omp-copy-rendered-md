import { existsSync, readFileSync } from "node:fs";

/** Whether this Linux host is WSL (interop or a Microsoft/WSL kernel). */
export function isWSL(): boolean {
	if (process.platform !== "linux") return false;
	if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true;
	try {
		return /microsoft|wsl/i.test(readFileSync("/proc/version", "utf8"));
	} catch {
		return false;
	}
}

/** Locate Windows PowerShell on Windows or through WSL interop. */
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
