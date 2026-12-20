import { TreePage, treeMetadata } from "@/components/trees/TreePage";

export const metadata = treeMetadata(false);

export default function Page() {
  return <TreePage zh={false} />;
}
