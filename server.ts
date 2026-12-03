// bb-plugin-rich-threads — a BB plugin backend entry.
//
// Rich Threads is a frontend-only plugin: it replaces the sidebar thread
// list with a richer, Cursor-style list. Everything it renders comes from
// the host's live sidebar threads view and the public plugin SDK, so the
// server entry has no behavior of its own.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default function (_bb: BbPluginApi): void {
  // Intentionally empty: no RPC, storage, commands, or services.
}
