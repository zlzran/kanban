# Kernel protocol v1

This directory is the language-neutral authority for the YishanKanban Kernel protocol. `schema.json` registers every `/v1` operation and defines the shared wire models. `npm run generate:kernel-contracts` generates the TypeScript and Swift models; `npm run check:kernel-contracts` rejects stale generated files, route drift, duplicate operation ids, and Go/schema protocol-version drift.

Version 1 currently includes:

- health and capability negotiation;
- bounded project pages;
- all lightweight kanban shells for one discovered project;
- bounded root-card pages for one kanban;
- ordered change events with resumable sequence numbers;
- the migrated project, kanban, task/directory, recurrence, statistics, and focus commands.

Protocol rules:

- every response is a success or a stable safe error;
- page limits are bounded and cursors are opaque outside their declared schema;
- mutations require a unique command id and may carry an expected record version;
- reconnecting event consumers resume after the last acknowledged sequence;
- user-visible clients localize `messageKey`; the kernel never sends raw implementation errors;
- `kanban` is the product term even though legacy TypeScript types still use `Board` internally.

The generated TypeScript core types are re-exported by `src/application/kernel/contracts.ts`; application-only aliases stay there. The generated Swift package is under `native/ios/YishanKanbanKernelContract`. `kanbanId` is translated to the legacy internal `boardId` at the TypeScript adapter boundary.
