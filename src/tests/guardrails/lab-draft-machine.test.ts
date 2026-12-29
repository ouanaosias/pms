import assert from "node:assert/strict";
import {
  canTransition,
  checkOptimisticVersion,
  isTerminalStatus,
  persistDraftArtifactWithRollback,
  requiredPermissionForTransition,
} from "../../domain/lab-drafts.js";

// 1. Transições válidas e inválidas
assert.equal(canTransition("draft", "in_review"), true);
assert.equal(canTransition("in_review", "approved"), true);
assert.equal(canTransition("approved", "promoted"), true);
assert.equal(canTransition("draft", "promoted"), false, "Não pode saltar de draft para promoted");
assert.equal(canTransition("promoted", "draft"), false, "promoted é terminal");
assert.equal(isTerminalStatus("promoted"), true);
assert.equal(isTerminalStatus("draft"), false);

// 2. Matriz RBAC granular por transição
assert.equal(requiredPermissionForTransition("in_review"), "lab_draft:write");
assert.equal(requiredPermissionForTransition("approved"), "lab_draft:approve");
assert.equal(requiredPermissionForTransition("rejected"), "lab_draft:approve");
assert.equal(requiredPermissionForTransition("promoted"), "lab_draft:publish");

// 3. Concorrência otimista (409 Conflict)
assert.equal(checkOptimisticVersion(1, 1), true);
assert.equal(checkOptimisticVersion(1, 2), false);

// 4. Rollback controlado em falha parcial PostgreSQL + MinIO
{
  const uploaded: string[] = [];
  const deleted: string[] = [];

  await assert.rejects(
    () =>
      persistDraftArtifactWithRollback(
        "drafts/test-rollback.json",
        '{"ok":false}',
        "application/json",
        async () => {
          throw new Error("DB failure simulada");
        },
        {
          put: async (key) => {
            uploaded.push(key);
          },
          del: async (key) => {
            deleted.push(key);
          },
        },
      ),
    /DB failure simulada/,
  );

  assert.deepEqual(uploaded, ["drafts/test-rollback.json"]);
  assert.deepEqual(deleted, ["drafts/test-rollback.json"], "Objeto órfão deve ser removido em rollback");
}

console.log("[test:lab-draft-machine] OK — máquina de estados, RBAC, versão e rollback validados.");
