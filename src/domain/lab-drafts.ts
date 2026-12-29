import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { s3Client } from "../clients.js";
import { config } from "../config.js";
import { getRequestContext } from "../observability/context.js";
import { traceDependency } from "../observability/deps.js";

export type LabDraftStatus = "draft" | "in_review" | "approved" | "rejected" | "promoted";

export const ALLOWED_TRANSITIONS: Record<LabDraftStatus, readonly LabDraftStatus[]> = {
  draft: ["in_review", "rejected"],
  in_review: ["approved", "rejected", "draft"],
  approved: ["promoted", "rejected"],
  rejected: ["draft"],
  promoted: [], // estado terminal
};

export const TRANSITION_PERMISSION: Record<LabDraftStatus, string> = {
  draft: "lab_draft:write",
  in_review: "lab_draft:write",
  approved: "lab_draft:approve",
  rejected: "lab_draft:approve",
  promoted: "lab_draft:publish",
};

export function canTransition(from: LabDraftStatus, to: LabDraftStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function isTerminalStatus(status: LabDraftStatus): boolean {
  return ALLOWED_TRANSITIONS[status].length === 0;
}

export function requiredPermissionForTransition(to: LabDraftStatus): string {
  return TRANSITION_PERMISSION[to];
}

export function checkOptimisticVersion(expectedVersion: number, currentVersion: number): boolean {
  return expectedVersion === currentVersion;
}

export async function persistDraftArtifactWithRollback<T>(
  key: string,
  content: string,
  contentType: string,
  persistFn: () => Promise<T>,
  storageOps?: {
    put: (key: string, content: string, contentType: string) => Promise<void>;
    del: (key: string) => Promise<void>;
  },
): Promise<T> {
  const put =
    storageOps?.put ??
    (async (k: string, body: string, ct: string) => {
      const requestId = getRequestContext()?.request_id;
      await traceDependency("s3", "draft_put_object", () =>
        s3Client.send(
          new PutObjectCommand({
            Bucket: config.s3.bucket,
            Key: k,
            Body: Buffer.from(body, "utf8"),
            ContentType: ct,
            ...(requestId ? { Metadata: { "x-request-id": requestId } } : {}),
          }),
        ),
      );
    });

  const del =
    storageOps?.del ??
    (async (k: string) => {
      await traceDependency("s3", "draft_rollback_delete_object", () =>
        s3Client.send(
          new DeleteObjectCommand({
            Bucket: config.s3.bucket,
            Key: k,
          }),
        ),
      );
    });

  await put(key, content, contentType);
  try {
    return await persistFn();
  } catch (err) {
    await del(key).catch(() => undefined);
    throw err;
  }
}
