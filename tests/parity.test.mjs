import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canForegroundIngestSatisfyPrecompact, chooseAutoIngestTarget, describeAutoIngestState } from "../src/auto-ingest-policy.js";
import { getDefaultPiHookSettings, normalizeHookSettingsPayload, shouldShowHookToast, shouldUseSilentSave } from "../src/hook-settings-policy.js";
import { getBundledInstructions } from "../src/instructions.ts";

function read(path) {
	return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

test("save prompts follow the upstream memory filing protocol", () => {
	const constants = read("src/constants.ts");
	for (const needle of [
		"mempalace_diary_write",
		"mempalace_add_drawer",
		"mempalace_kg_add",
		"mempalace_check_duplicate",
	]) {
		assert.match(constants, new RegExp(needle));
	}
});

test("instructions tool prefers CLI-backed upstream instructions with bundled fallback", () => {
	const tools = read("src/tools.ts");
	assert.match(tools, /runMemPalace\(pi, \["instructions", params\.name\]/);
	assert.match(tools, /source: "cli"/);
	assert.match(tools, /source: "bundled"/);
});

test("bundled init instructions include isolated installation commands", () => {
	const instructions = getBundledInstructions("init");
	assert.match(instructions, /```bash/);
	assert.match(instructions, /uv tool install mempalace/);
	assert.match(instructions, /pipx install --global mempalace/);
});

test("auto-ingest target selection prefers env then session then cwd", () => {
	assert.deepEqual(chooseAutoIngestTarget({ envTarget: "/env", sessionTarget: "/session", cwdTarget: "/cwd" }), {
		targetPath: "/env",
		targetSource: "env",
	});
	assert.deepEqual(chooseAutoIngestTarget({ sessionTarget: "/session", cwdTarget: "/cwd" }), {
		targetPath: "/session",
		targetSource: "session",
	});
	assert.deepEqual(chooseAutoIngestTarget({ cwdTarget: "/cwd" }), {
		targetPath: "/cwd",
		targetSource: "cwd",
	});
	assert.deepEqual(chooseAutoIngestTarget({}), {});
});

test("precompact only treats env or session ingest as sufficient preservation", () => {
	assert.equal(canForegroundIngestSatisfyPrecompact({ started: true, targetSource: "env", result: { code: 0 } }), true);
	assert.equal(canForegroundIngestSatisfyPrecompact({ started: true, targetSource: "session", result: { code: 0 } }), true);
	assert.equal(canForegroundIngestSatisfyPrecompact({ started: true, targetSource: "cwd", result: { code: 0 } }), false);
	assert.equal(canForegroundIngestSatisfyPrecompact({ started: true, targetSource: "session", result: { code: 1 } }), false);
	assert.equal(canForegroundIngestSatisfyPrecompact({ started: false, targetSource: "session", result: { code: 0 } }), false);
});

test("doctor labels background auto-ingest as queued instead of implying success", () => {
	assert.equal(describeAutoIngestState({ started: true, mode: "background" }), "queued (background)");
	assert.equal(describeAutoIngestState({ started: true, mode: "foreground", result: { code: 0 } }), "exit 0");
});

test("hook settings map upstream fields onto Pi behavior with sensible defaults", () => {
	assert.deepEqual(getDefaultPiHookSettings(), { silent_save: false, desktop_toast: true });
	assert.deepEqual(normalizeHookSettingsPayload({ settings: { silent_save: true, desktop_toast: false } }), {
		silent_save: true,
		desktop_toast: false,
	});
	assert.equal(shouldUseSilentSave({ silent_save: true }), true);
	assert.equal(shouldUseSilentSave(undefined), false);
	assert.equal(shouldShowHookToast({ desktop_toast: false }), false);
	assert.equal(shouldShowHookToast(undefined), true);
});

test("precompact first attempts synchronous ingest and only blocks on fallback", () => {
	const hooks = read("src/hooks.ts");
	assert.match(hooks, /maybeAutoIngest\(runtime\.mine, ctx, event\.signal, "foreground"\)/);
	assert.doesNotMatch(hooks, /maybeAutoIngest\(pi,/);
	assert.match(hooks, /canForegroundIngestSatisfyPrecompact\(ingest\)/);
	assert.match(hooks, /return \{ cancel: true \}/);
});

test("precompact save prompt is sent after the cancelled compaction, not during it", () => {
	const hooks = read("src/hooks.ts");
	const before = hooks.slice(hooks.indexOf('"session_before_compact"'), hooks.indexOf('"session_compact_failed"'));
	assert.ok(before.length > 0, "session_before_compact must be registered before session_compact_failed");
	// pi throws "Cannot submit a prompt while compaction is in progress" for any prompt sent here.
	assert.doesNotMatch(before, /sendUserMessage\(/);
	assert.match(hooks, /pi\.on\("session_compact_failed"[\s\S]*sendUserMessage\(pi, ctx, text\)/);
});

test("hook checkpoints honor hook settings semantics and surface toasts", () => {
	const hooks = read("src/hooks.ts");
	assert.match(hooks, /runtime\.refreshHookSettings/);
	assert.match(hooks, /runtime\.acknowledgeMemoriesFiledAway/);
	assert.match(hooks, /runtime\.reconnectPalace/);
	assert.match(hooks, /MemPalace auto-save checkpoint queued silently/);
	assert.match(hooks, /shouldUseSilentSave\(hookSettings\)/);
	assert.match(hooks, /shouldShowHookToast\(hookSettings\)/);
	assert.match(hooks, /MemPalace pre-compact ingest completed/);
	assert.match(hooks, /MemPalace pre-compact save checkpoint triggered/);
});

test("doctor reports parity-sensitive MCP visibility", () => {
	const commands = read("src/commands.ts");
	assert.match(commands, /memory filing tools available:/);
	assert.match(commands, /system support tools available:/);
	assert.match(commands, /upstream documented tools missing from current MCP server:/);
	assert.match(commands, /describeAutoIngestState/);
	assert.match(commands, /hook settings: silent_save=/);
	assert.match(commands, /memories filed away:/);
	assert.match(commands, /last reconnect:/);
});

test("successful MCP connection auto-registers discovered tools and caches hook settings", () => {
	const runtime = read("src/runtime.ts");
	assert.match(runtime, /this\.registerDiscoveredMcpTools\(\)/);
	assert.match(runtime, /registerDiscoveredFallbackTools/);
	assert.match(runtime, /async refreshHookSettings/);
	assert.match(runtime, /"mempalace_hook_settings"/);
	assert.match(runtime, /async acknowledgeMemoriesFiledAway/);
	assert.match(runtime, /async reconnectPalace/);
});

test("CLI write tools trigger reconnect after successful writes", () => {
	const tools = read("src/tools.ts");
	assert.match(tools, /await runtime\.reconnectPalace\(signal\)/);
	assert.match(tools, /MemPalace reconnect: refreshed MCP state after CLI mine/);
});


test("MCP client enforces internal connect and request timeouts and attempts mempalace-mcp binary", () => {
	const mcpClient = read("src/mcp-client.ts");
	assert.match(mcpClient, /\["mempalace-mcp", \[\]\]/);
	assert.match(mcpClient, /DEFAULT_MCP_CONNECT_TIMEOUT_MS/);
	assert.match(mcpClient, /DEFAULT_MCP_REQUEST_TIMEOUT_MS/);
	assert.match(mcpClient, /timed out after \$\{timeoutMs\}ms during initialize\/tools\/list/);
	assert.match(mcpClient, /MemPalace MCP request timed out after \$\{timeoutMs\}ms: \$\{method\}/);
});


test("local backend discovers tools from MemPalace Python TOOLS and includes synthetic system-tool fallbacks", () => {
	const backend = read("src/local-backend.ts");
	assert.match(backend, /import mempalace\.mcp_server as mcp_server/);
	assert.match(backend, /_restore_stdout/);
	assert.match(backend, /TOOLS = mcp_server\.TOOLS/);
	assert.match(backend, /spec.get\("input_schema"\)/);
	assert.match(backend, /tool\["handler"\]\(\*\*params\)/);
	assert.match(backend, /fallback_supported/);
	assert.match(backend, /mempalace_hook_settings/);
	assert.match(backend, /mempalace_memories_filed_away/);
	assert.match(backend, /mempalace_reconnect/);
	assert.match(backend, /mergeSyntheticTools/);
});


test("MCP client keeps stdout reader open after startup for later tool calls", () => {
	const mcpClient = read("src/mcp-client.ts");
	assert.match(mcpClient, /private stdoutReader\?: readline\.Interface/);
	assert.match(mcpClient, /this\.stdoutReader = rl/);
	assert.doesNotMatch(mcpClient, /if \(startupComplete\) \{\s*rl\.close\(\);\s*\}/);
});


test("runtime opens an MCP circuit breaker for transport failures, keeps tool errors local, and routes dynamic tools through fallback", () => {
	const runtime = read("src/runtime.ts");
	const mcpClient = read("src/mcp-client.ts");
	assert.match(runtime, /mcpCircuitOpen = false/);
	// The circuit is process state: persisting it kept MCP off across resume and /reload.
	assert.doesNotMatch(runtime, /mcpCircuitOpen: this\.mcpCircuitOpen/);
	assert.doesNotMatch(runtime, /this\.mcpCircuitOpen = data\./);
	assert.match(runtime, /tripMcpCircuit/);
	assert.match(runtime, /const kind = getMcpErrorKind\(error\)/);
	assert.match(runtime, /if \(kind === "transport"\)/);
	assert.match(runtime, /runSyntheticLocalFallbackTool/);
	assert.match(runtime, /return this\.runFallbackTool\(tool\.name/);
	assert.match(runtime, /registerDynamicTool/);
	assert.match(runtime, /recordFallback\(/);
	assert.match(mcpClient, /createTaggedMcpError/);
	assert.match(mcpClient, /getMcpErrorKind/);
	assert.match(mcpClient, /"transport"/);
	assert.match(mcpClient, /"tool"/);
});


test("doctor and session start report fallback backend readiness and circuit state", () => {
	const commands = read("src/commands.ts");
	const hooks = read("src/hooks.ts");
	const renderers = read("src/renderers.ts");
	assert.match(commands, /mcp circuit:/);
	assert.match(commands, /local fallback discovery:/);
	assert.match(commands, /fallback-registered dynamic tools:/);
	assert.match(commands, /last fallback:/);
	assert.match(hooks, /ensureLocalFallbackTools/);
	assert.match(hooks, /MemPalace local fallback ready/);
	assert.match(renderers, /reportsMissingItems/);
	assert.match(renderers, /!line\.endsWith\(": none"\)/);
});


test("status and search tools delegate fallback handling through the shared runtime", () => {
	const tools = read("src/tools.ts");
	assert.match(tools, /runtime\.runFallbackTool\("mempalace_status"/);
	assert.match(tools, /runtime\.runFallbackTool\(\s*"mempalace_search"/);
});

test("repo docs include Claude-plugin parity documentation and isolated runtime guidance", () => {
	const readme = read("README.md");
	const parity = read("docs/claude-plugin-parity.md");
	const runtime = read("src/python-runtime.ts");
	assert.match(readme, /docs\/claude-plugin-parity\.md/);
	assert.match(readme, /pipx install mempalace/);
	assert.match(readme, /pipx install --global mempalace/);
	assert.match(readme, /MEMPALACE_PYTHON/);
	assert.match(parity, /Parity matrix/);
	assert.match(parity, /Intentional Pi-specific deviations/);
	assert.match(parity, /uv tool, per-user pipx, and global pipx/);
	assert.match(runtime, /MEMPALACE_PYTHON/);
	assert.match(runtime, /mempalace-mcp/);
});

test("a compaction cancelled for a save checkpoint is resumed, not abandoned", () => {
	// Cancelling session_before_compact used to be terminal: /compact filed memories and
	// stopped there, and because any later user message changes the warning key, running
	// it again was cancelled again — context never dropped. The cancel now arms a resume
	// that agent_end fires once the save turn finishes.
	const hooks = read("src/hooks.ts");
	assert.match(hooks, /resumeCompactionAfterSave = true;\s*\n\s*return \{ cancel: true \};/);
	assert.match(hooks, /if \(resumeCompactionAfterSave\) \{[\s\S]*?ctx\.compact\(/);
	// The resume must come before the interval auto-save, or that injects another prompt
	// and defers the compaction the caller asked for all over again.
	const agentEnd = hooks.slice(hooks.indexOf('pi.on("agent_end"'));
	assert.ok(
		agentEnd.indexOf("resumeCompactionAfterSave") < agentEnd.indexOf("countRelevantUserMessages"),
		"the resume check must precede the interval auto-save in agent_end",
	);
	// One shot: the flag is cleared before compacting so a cancel cannot loop.
	assert.match(hooks, /resumeCompactionAfterSave = false;\s*\n\s*ctx\.compact\(/);
});

test("the save-prompt marker is excluded from the relevant-message key", () => {
	// This is what makes the resume work: the injected prompt must not change the key, or
	// session_before_compact sees a new one and cancels the resumed compaction too.
	const utils = read("src/utils.ts");
	assert.match(utils, /if \(text\.includes\(AUTO_SAVE_MARKER\)\) continue;/);
});

test("auto-ingest mines the session folder as conversations", () => {
	// 2026-11-05: mined as a project, 7 pi transcripts were 13,656 drawers of raw JSON.
	const utils = read("src/utils.ts");
	assert.match(utils, /targetSource === "session" \? "convos" : undefined/);
	assert.match(utils, /mine\(targetPath, mineSignal, mineMode\)/);
	const runtime = read("src/runtime.ts");
	assert.match(runtime, /mode \? \{ source: targetPath, mode \} : \{ source: targetPath \}/);
	assert.match(runtime, /\["mine", targetPath, \.\.\.modeArgs\]/);
});

test("mempalace_reconnect closes the MCP circuit before it calls, so it can recover in-session", () => {
	// 2026-11-25: the shared server came back, but reconnect was routed through the open circuit
	// like every other tool and refused, so only a new session could recover.
	const runtime = read("src/runtime.ts");
	assert.match(runtime, /resetMcpCircuit\(\) \{[^}]*this\.mcpCircuitOpen = false;[^}]*this\.disabledMcpTools\.clear\(\);/s);
	assert.match(runtime, /if \(tool\.name === "mempalace_reconnect"\) this\.resetMcpCircuit\(\);\s*const mcpResult = await this\.maybeCallMcpTool/);
});
