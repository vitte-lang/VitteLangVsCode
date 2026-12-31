/* --------------------------------------------------------------------------
 * commands.ts — gestion centralisée des commandes LSP (serveur)
 * Inspiré de C/C++, rust-analyzer, TypeScript
 * -------------------------------------------------------------------------- */

import type {
  Connection,
  ExecuteCommandParams,
  InitializeParams,
  ClientCapabilities
} from "vscode-languageserver/node";

/* =========================================
 * Déclarations officielles des commandes
 * ========================================= */

export const VITTE_COMMANDS = {
  SHOW_SERVER_LOG: "vitte.showServerLog",
  RESTART_SERVER: "vitte.restartServer",
  RUN_ACTION: "vitte.runAction",
  RUN_ACTION_ARGS: "vitte.runActionWithArgs",
  DEBUG_RUN_FILE: "vitte.debug.runFile",
  DEBUG_ATTACH: "vitte.debug.attachServer"
} as const;

export type CommandId = typeof VITTE_COMMANDS[keyof typeof VITTE_COMMANDS];

/* =========================================
 * Charges utiles typées
 * ========================================= */

interface DebugAttachArgs {
  host?: string;     // default 127.0.0.1
  port?: number;     // default 6009
  timeoutMs?: number; // default 10000
}

/* =========================================
 * API d’enregistrement + capabilities
 * ========================================= */

interface CommandResult {
  ok: boolean;
}

export function registerCommands(connection: Connection): CommandId[] {
  connection.onExecuteCommand((params: ExecuteCommandParams) => {
    try {
      return handleCommand(connection, params);
    } catch (err: unknown) {
      const message = formatError(err);
      connection.console.error(`Erreur commande ${params.command}: ${message}`);
      connection.window.showErrorMessage(`Commande "${params.command}": ${message}`);
      return null;
    }
  });
  return Object.values(VITTE_COMMANDS);
}

/** À utiliser dans la réponse d'initialize: executeCommandProvider */
export function buildExecuteCommandProvider() {
  return { commands: Object.values(VITTE_COMMANDS) as string[] };
}

/** Optionnel: log des capabilities client */
export function logClientCaps(params: InitializeParams, connection: Connection) {
  const caps: ClientCapabilities | undefined = params.capabilities;
  connection.console.info(`Client: ${params.clientInfo?.name ?? "unknown"} v${params.clientInfo?.version ?? "?"}`);
  connection.console.info(`Workspace edits supported: ${!!caps?.workspace}`);
}

/* =========================================
 * Dispatcher central
 * ========================================= */

function handleCommand(connection: Connection, params: ExecuteCommandParams): CommandResult | null {
  const { command, arguments: rawArgs } = params;
  const args = Array.isArray(rawArgs) ? (rawArgs as unknown[]) : undefined;

  switch (command) {
    case VITTE_COMMANDS.SHOW_SERVER_LOG:
      connection.console.info("📜 Vitte: ouverture du journal LSP (stub).");
      return ok();

    case VITTE_COMMANDS.RESTART_SERVER:
      connection.console.warn("🔄 Vitte: demande de redémarrage du serveur (stub).");
      return ok();

    case VITTE_COMMANDS.RUN_ACTION:
      connection.console.log("⚡ Vitte: exécution d’une action rapide générique.");
      return ok();

    case VITTE_COMMANDS.RUN_ACTION_ARGS:
      connection.console.log(`⚡ Vitte: action avec args: ${safeJson(args)}`);
      return ok();

    case VITTE_COMMANDS.DEBUG_RUN_FILE: {
      const uri = readStringArg(args, 0);
      return debugRunFile(connection, uri);
    }

    case VITTE_COMMANDS.DEBUG_ATTACH: {
      const a = readObjectArg<DebugAttachArgs>(args, 0) ?? {};
      return debugAttach(connection, a);
    }

    default:
      connection.console.warn(`Commande non reconnue: ${command}`);
      return null;
  }
}

/* =========================================
 * Implémentations (stubs réalistes)
 * ========================================= */

function debugRunFile(connection: Connection, uri?: string): CommandResult {
  if (!uri) {
    connection.console.error("🐞 debug.runFile: aucun fichier fourni.");
    return fail();
  }
  connection.console.log(`🐞 Lancement debug sur fichier: ${uri}`);
  return ok();
}

function debugAttach(connection: Connection, a: DebugAttachArgs): CommandResult {
  const host = a.host ?? "127.0.0.1";
  const port = a.port ?? 6009;
  const timeout = a.timeoutMs ?? 10_000;
  connection.console.log(`🐞 Attach au serveur debug ${host}:${port} (timeout ${timeout}ms).`);
  return ok();
}

/* =========================================
 * Utilitaires génériques
 * ========================================= */

function readStringArg(args: unknown[] | undefined, index: number): string | undefined {
  const v = args?.[index];
  return typeof v === "string" ? v : undefined;
}

function readObjectArg<T>(args: unknown[] | undefined, index: number): T | undefined {
  const v = args?.[index];
  return isRecord(v) ? (v as T) : undefined;
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function formatError(err: unknown): string {
  if (err instanceof Error && typeof err.message === "string") {
    return err.message;
  }
  return String(err);
}

function ok(): CommandResult {
  return { ok: true };
}

function fail(): CommandResult {
  return { ok: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
