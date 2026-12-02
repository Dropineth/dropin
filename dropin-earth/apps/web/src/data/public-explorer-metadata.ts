import type { Metadata } from "next";
import { canopyProofPublicProjectIdSchema } from "@dropin/schemas/canopyproof-public-explorer";
import { isProductionSite } from "./life/navigation";
import { publicPageMetadata } from "./public-page-metadata";

export function publicExplorerRecordMetadata(id: string, language: string | string[] | undefined): Metadata {
  const projectId = canopyProofPublicProjectIdSchema.safeParse(id);
  const path = projectId.success ? `/explorer/project/${projectId.data}` : "/explorer";

  return {
    ...publicPageMetadata(path, language,
      ["Check a public project record · CanopyProof", "核对公开项目记录 · CanopyProof"],
      ["Check publication and review status using the ID supplied with a public project record.", "使用公开记录附带的项目编号核对发布与审核状态。"]),
    // A formatted ID does not prove publication. The client resolves status on demand.
    robots: { index: false, follow: isProductionSite },
  };
}
